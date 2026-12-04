//! Cosa serve al server MCP per eseguire gli strumenti del browser: l'engine lo riceve alla costruzione
//! (in produzione l'implementazione sulle WebView, nei test un finto).

use serde_json::Value;

/// Chi chiama: la conversazione e il suo progetto (le schede sono quelle della finestra del progetto).
#[derive(Debug, Clone, PartialEq)]
pub struct ToolCtx {
    pub project_id: String,
    pub session_id: String,
}

/// Una parte del risultato di uno strumento.
#[derive(Debug, Clone, PartialEq)]
pub enum ToolContent {
    Text(String),
    /// Screenshot: JPEG, molto più leggero di un PNG di una pagina su schermo Retina.
    Jpeg(Vec<u8>),
}

pub trait BrowserHost: Send + Sync + 'static {
    /// Esegue lo strumento `tool` (nome senza prefisso, es. `browser_tabs`). `Err` = errore dello strumento,
    /// con un testo leggibile per Claude.
    fn call(&self, ctx: &ToolCtx, tool: &str, args: &Value) -> Result<Vec<ToolContent>, String>;
}

/// Nessun browser: ogni strumento risponde con un errore.
pub struct NoBrowser;

impl BrowserHost for NoBrowser {
    fn call(&self, _ctx: &ToolCtx, _tool: &str, _args: &Value) -> Result<Vec<ToolContent>, String> {
        Err("browser non disponibile".into())
    }
}
