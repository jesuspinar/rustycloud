//! The signed-in user's account.

use axum::Json;
use axum::extract::State;

use crate::AppState;
use crate::http::api::Me;
use crate::http::error::ApiResult;
use crate::http::middleware::AuthUser;

pub async fn get_me(State(state): State<AppState>, auth: AuthUser) -> ApiResult<Json<Me>> {
    Ok(Json(Me::of(&state, &auth.user).await?))
}
