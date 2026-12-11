//! Ursache eines Netzwerkfehlers der Update-Prüfung (panary/panary-core#1611).
//!
//! `tauri-plugin-updater` reicht Transportfehler als `reqwest::Error` mit `#[error(transparent)]` an JS. Deren
//! `Display` schreibt nur „error sending request for url (…)“ und lässt die Fehlerkette (`source()`) weg, in der
//! DNS, TLS, abgelehnte Verbindung und Proxy stehen. Dieser Befehl schickt denselben GET noch einmal, in derselben
//! TLS-Variante (rustls mit ring und Plattform-Verifier) und mit System-Proxy, und gibt die Kette zurück.
//! Er lädt nichts herunter und prüft nur den ersten Endpoint, nicht die Installer-URL (Umleitung auf
//! `objects.githubusercontent.com`).

use serde::Serialize;
use std::error::Error;
use std::time::Duration;

/// Höchstens so viele Stufen der Fehlerkette, damit keine Endlosketten in die Logdatei laufen.
const MAX_CHAIN_DEPTH: usize = 8;
/// Höchstens so viele Zeichen je Stufe.
const MAX_CHAIN_STEP_CHARS: usize = 300;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Serialize, Debug, PartialEq)]
pub struct UpdateDiagnosis {
    /// `true`, wenn der Endpoint mit einem Erfolgsstatus antwortet.
    ok: bool,
    /// HTTP-Status, falls überhaupt eine Antwort kam.
    status: Option<u16>,
    /// Fehlerkette von außen nach innen, leer bei einer Antwort.
    chain: Vec<String>,
}

fn truncate_chars(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_owned();
    }
    let mut cut: String = text.chars().take(max).collect();
    cut.push('…');
    cut
}

/// Die Kette aus `source()`, begrenzt auf [`MAX_CHAIN_DEPTH`] Stufen zu je [`MAX_CHAIN_STEP_CHARS`] Zeichen.
fn format_chain(error: &(dyn Error + 'static)) -> Vec<String> {
    let mut chain = Vec::new();
    let mut current: Option<&(dyn Error + 'static)> = Some(error);
    while let Some(err) = current {
        if chain.len() >= MAX_CHAIN_DEPTH {
            break;
        }
        chain.push(truncate_chars(&err.to_string(), MAX_CHAIN_STEP_CHARS));
        current = err.source();
    }
    chain
}

/// Erster Updater-Endpoint aus der Plugin-Konfiguration (`plugins.updater.endpoints[0]`).
fn first_endpoint(updater_config: Option<&serde_json::Value>) -> Option<String> {
    updater_config?
        .get("endpoints")?
        .as_array()?
        .first()?
        .as_str()
        .map(str::to_owned)
}

/// Sucht Ursache und Kette eines gescheiterten Zugriffs auf den Update-Endpoint.
///
/// Der Endpoint kommt aus der Konfiguration, nicht aus einem JS-Parameter: Der Befehl ist so kein Weg, aus dem
/// Webview beliebige Adressen anzufragen. Scheitert schon der Aufbau, liefert er `Err`, die Prüfung selbst
/// liefert immer `Ok` (mit `ok: false` und der Kette).
#[tauri::command]
pub async fn diagnose_update_endpoint(app: tauri::AppHandle) -> Result<UpdateDiagnosis, String> {
    let endpoint = first_endpoint(app.config().plugins.0.get("updater"))
        .ok_or_else(|| "Kein Updater-Endpoint konfiguriert".to_string())?;

    // Wie das Updater-Plugin: Ohne installierten Provider scheitert `rustls-no-provider` beim Bauen des Clients.
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }

    let client = reqwest::Client::builder()
        .user_agent("panary-pos-update-diagnose")
        .timeout(REQUEST_TIMEOUT)
        .build()
        .map_err(|e| format!("HTTP-Client nicht baubar: {e}"))?;

    Ok(match client.get(&endpoint).send().await {
        Ok(response) => UpdateDiagnosis {
            ok: response.status().is_success(),
            status: Some(response.status().as_u16()),
            chain: Vec::new(),
        },
        Err(error) => UpdateDiagnosis {
            ok: false,
            status: None,
            chain: format_chain(&error),
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fmt;

    #[derive(Debug)]
    struct Link {
        text: String,
        source: Option<Box<Link>>,
    }

    impl fmt::Display for Link {
        fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
            f.write_str(&self.text)
        }
    }

    impl Error for Link {
        fn source(&self) -> Option<&(dyn Error + 'static)> {
            self.source.as_deref().map(|s| s as &(dyn Error + 'static))
        }
    }

    fn nested(depth: usize, text: &str) -> Link {
        let mut link = Link {
            text: format!("{text}{depth}"),
            source: None,
        };
        for level in (0..depth).rev() {
            link = Link {
                text: format!("{text}{level}"),
                source: Some(Box::new(link)),
            };
        }
        link
    }

    #[test]
    fn kette_von_aussen_nach_innen() {
        let error = Link {
            text: "error sending request".into(),
            source: Some(Box::new(Link {
                text: "client error (Connect)".into(),
                source: Some(Box::new(Link {
                    text: "dns error".into(),
                    source: None,
                })),
            })),
        };
        assert_eq!(
            format_chain(&error),
            vec![
                "error sending request",
                "client error (Connect)",
                "dns error"
            ]
        );
    }

    #[test]
    fn kette_hoechstens_acht_stufen() {
        let chain = format_chain(&nested(20, "stufe "));
        assert_eq!(chain.len(), MAX_CHAIN_DEPTH);
        assert_eq!(chain[0], "stufe 0");
        assert_eq!(chain[7], "stufe 7");
    }

    #[test]
    fn stufe_wird_nach_zeichen_gekuerzt_nicht_nach_bytes() {
        let long = "ä".repeat(MAX_CHAIN_STEP_CHARS + 50);
        let chain = format_chain(&Link {
            text: long,
            source: None,
        });
        assert_eq!(chain[0].chars().count(), MAX_CHAIN_STEP_CHARS + 1);
        assert!(chain[0].ends_with('…'));
        let exact = "x".repeat(MAX_CHAIN_STEP_CHARS);
        assert_eq!(
            format_chain(&Link {
                text: exact.clone(),
                source: None
            })[0],
            exact
        );
    }

    #[test]
    fn endpoint_kommt_aus_der_konfiguration() {
        let config = serde_json::json!({ "endpoints": ["https://a.example/latest.json", "https://b.example"] });
        assert_eq!(
            first_endpoint(Some(&config)).as_deref(),
            Some("https://a.example/latest.json")
        );
        assert_eq!(first_endpoint(None), None);
        assert_eq!(
            first_endpoint(Some(&serde_json::json!({ "endpoints": [] }))),
            None
        );
        assert_eq!(
            first_endpoint(Some(&serde_json::json!({ "endpoints": [7] }))),
            None
        );
    }
}
