//! Trash endpoints (contracts/openapi.yaml tag `trash`, FR-007).

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use rustycloud_core::storage::entry::Entry;
use rustycloud_core::trash::{self, TrashEntry};
use uuid::Uuid;

use crate::AppState;
use crate::http::error::{ApiError, ApiResult};
use crate::http::middleware::AuthUser;

/// Trash ids are UUIDs; anything else cannot exist.
fn trash_id(raw: &str) -> ApiResult<String> {
    Uuid::parse_str(raw)
        .map(|id| id.to_string())
        .map_err(|_| ApiError::not_found())
}

/// `GET /trash`.
pub async fn list(
    State(state): State<AppState>,
    auth: AuthUser,
) -> ApiResult<Json<Vec<TrashEntry>>> {
    Ok(Json(trash::list(&state.pool, auth.user.id).await?))
}

/// `DELETE /trash`: empties the trash.
pub async fn empty(State(state): State<AppState>, auth: AuthUser) -> ApiResult<StatusCode> {
    let store = state.store(&auth.user).await?;
    trash::empty(&store).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `DELETE /trash/{id}`: deletes one entry permanently.
pub async fn delete(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let id = trash_id(&id)?;
    let store = state.store(&auth.user).await?;
    trash::delete(&store, &id).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /trash/{id}/restore`.
pub async fn restore(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Entry>> {
    let id = trash_id(&id)?;
    let store = state.store(&auth.user).await?;
    Ok(Json(trash::restore(&store, &id).await?))
}
