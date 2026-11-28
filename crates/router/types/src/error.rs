use thiserror::Error;

#[derive(Debug, Error)]
pub enum RouterError {
    #[error("parse error at {location}: {message}")]
    Parse { location: String, message: String },
    #[error("unsupported dialect construct {construct} at {location}")]
    UnsupportedDialect { construct: String, location: String },
    #[error("invalid board: {0}")]
    InvalidBoard(String),
    #[error("invalid routing rules: {0}")]
    InvalidRules(String),
    #[error("geometry error: {0}")]
    Geometry(String),
    #[error("routing stopped: {0}")]
    Stopped(String),
    #[error("routing cancelled")]
    Cancelled,
    #[error("validation failed: {0}")]
    Validation(String),
    #[error("feature not implemented: {0}")]
    NotImplemented(String),
    #[error(transparent)]
    Io(#[from] std::io::Error),
}
