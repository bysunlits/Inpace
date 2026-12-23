use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use inpace_core::{
    api::TaskView,
    rules::ValidationError,
    time::TimeError,
};
use serde_json::json;

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    Invalid(String),
    #[error("invalid or missing credential")]
    Unauthorized,
    #[error("forbidden")]
    Forbidden,
    #[error("{0} was not found")]
    NotFound(&'static str),
    #[error("{message}")]
    Conflict {
        message: String,
        current_version: Option<i64>,
        latest_task: Option<Box<TaskView>>,
    },
    #[error("{0}")]
    Unavailable(String),
    #[error(transparent)]
    Internal(#[from] anyhow::Error),
}

impl Error {
    pub fn invalid(message: impl ToString) -> Self {
        Self::Invalid(message.to_string())
    }

    pub fn conflict(message: impl Into<String>) -> Self {
        Self::Conflict {
            message: message.into(),
            current_version: None,
            latest_task: None,
        }
    }

    pub fn state_version_conflict(current_version: i64) -> Self {
        Self::Conflict {
            message: format!("state_version conflict; current state_version is {current_version}"),
            current_version: Some(current_version),
            latest_task: None,
        }
    }

    pub fn calendar_conflict(message: impl Into<String>, latest_task: Option<TaskView>) -> Self {
        Self::Conflict {
            message: message.into(),
            current_version: None,
            latest_task: latest_task.map(Box::new),
        }
    }

    pub fn code(&self) -> &'static str {
        match self {
            Self::Invalid(_) => "invalid_request",
            Self::Unauthorized => "unauthorized",
            Self::Forbidden => "forbidden",
            Self::NotFound(_) => "not_found",
            Self::Conflict {
                latest_task: Some(_),
                ..
            } => "calendar_conflict",
            Self::Conflict { .. } => "conflict",
            Self::Unavailable(_) => "unavailable",
            Self::Internal(_) => "internal",
        }
    }
}

impl From<rusqlite::Error> for Error {
    fn from(error: rusqlite::Error) -> Self {
        Self::Internal(error.into())
    }
}

impl From<serde_json::Error> for Error {
    fn from(error: serde_json::Error) -> Self {
        Self::Internal(error.into())
    }
}

impl From<TimeError> for Error {
    fn from(error: TimeError) -> Self {
        Self::Invalid(error.to_string())
    }
}

impl From<ValidationError> for Error {
    fn from(error: ValidationError) -> Self {
        Self::Invalid(error.to_string())
    }
}

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        let status = match self {
            Self::Invalid(_) => StatusCode::BAD_REQUEST,
            Self::Unauthorized => StatusCode::UNAUTHORIZED,
            Self::Forbidden => StatusCode::FORBIDDEN,
            Self::NotFound(_) => StatusCode::NOT_FOUND,
            Self::Conflict { .. } => StatusCode::CONFLICT,
            Self::Unavailable(_) => StatusCode::SERVICE_UNAVAILABLE,
            Self::Internal(ref error) => {
                tracing::error!(%error, "request failed");
                StatusCode::INTERNAL_SERVER_ERROR
            }
        };
        let message = if status == StatusCode::INTERNAL_SERVER_ERROR {
            "internal server error".to_owned()
        } else {
            self.to_string()
        };
        let mut err_obj = json!({
            "code": self.code(),
            "message": message,
        });
        if let Self::Conflict {
            current_version,
            latest_task,
            ..
        } = &self
        {
            if let Some(ver) = current_version {
                err_obj["current_version"] = json!(ver);
            }
            if let Some(task) = latest_task {
                err_obj["latest_task"] = serde_json::to_value(task).unwrap_or(json!(null));
            }
        }
        (status, Json(json!({ "error": err_obj }))).into_response()
    }
}
