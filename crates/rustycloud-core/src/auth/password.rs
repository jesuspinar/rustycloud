//! Argon2id hashing of user passwords (research R6).
//!
//! Hashing runs on the blocking pool behind a 2-permit semaphore, so at most two hashes
//! (about 19 MiB each with the default parameters) are in memory at once on 1 GB devices.

use std::sync::Arc;

use argon2::Argon2;
use argon2::password_hash::phc::PasswordHash;
use argon2::password_hash::{PasswordHasher as _, PasswordVerifier as _};
use tokio::sync::Semaphore;

use crate::{Error, Result};

pub const MIN_PASSWORD_CHARS: usize = 10;
pub const MAX_PASSWORD_CHARS: usize = 256;

/// Checks the password length rules (10–256 characters, no composition rules).
pub fn validate_password(password: &str) -> Result<()> {
    let n = password.chars().count();
    if n < MIN_PASSWORD_CHARS {
        return Err(Error::Invalid(format!(
            "password: must be at least {MIN_PASSWORD_CHARS} characters long"
        )));
    }
    if n > MAX_PASSWORD_CHARS {
        return Err(Error::Invalid(format!(
            "password: must be at most {MAX_PASSWORD_CHARS} characters long"
        )));
    }
    Ok(())
}

#[derive(Clone)]
pub struct PasswordHasher {
    permits: Arc<Semaphore>,
    /// A real hash of a random password, verified when the username does not exist so that
    /// response time does not reveal which usernames exist.
    dummy: Arc<tokio::sync::OnceCell<String>>,
}

impl Default for PasswordHasher {
    fn default() -> Self {
        Self::new()
    }
}

impl PasswordHasher {
    pub fn new() -> Self {
        Self {
            permits: Arc::new(Semaphore::new(2)),
            dummy: Arc::default(),
        }
    }

    /// Hashes a password into an Argon2id PHC string.
    pub async fn hash(&self, password: &str) -> Result<String> {
        let _permit = self
            .permits
            .acquire()
            .await
            .map_err(|e| Error::Internal(e.to_string()))?;
        let password = password.to_owned();
        tokio::task::spawn_blocking(move || {
            let hash: PasswordHash = Argon2::default()
                .hash_password(password.as_bytes())
                .map_err(|e| Error::Internal(format!("password hashing failed: {e}")))?;
            Ok(hash.to_string())
        })
        .await?
    }

    /// Whether `password` matches the PHC string.
    pub async fn verify(&self, password: &str, phc: &str) -> Result<bool> {
        let _permit = self
            .permits
            .acquire()
            .await
            .map_err(|e| Error::Internal(e.to_string()))?;
        let password = password.to_owned();
        let phc = phc.to_owned();
        tokio::task::spawn_blocking(move || {
            let Ok(parsed) = PasswordHash::new(&phc) else {
                return Ok(false);
            };
            Ok(Argon2::default()
                .verify_password(password.as_bytes(), &parsed)
                .is_ok())
        })
        .await?
    }

    /// Spends the same time as `verify` for a username that does not exist. Always `false`.
    pub async fn verify_dummy(&self, password: &str) -> Result<bool> {
        let dummy = self
            .dummy
            .get_or_try_init(|| async { self.hash(&crate::auth::tokens::random_token()).await })
            .await?
            .clone();
        self.verify(password, &dummy).await.map(|_| false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn hashes_and_verifies() {
        let h = PasswordHasher::new();
        let phc = h.hash("correct horse battery").await.unwrap();
        assert!(phc.starts_with("$argon2id$"));
        assert!(!phc.contains("correct horse"));
        assert!(h.verify("correct horse battery", &phc).await.unwrap());
        assert!(!h.verify("wrong password", &phc).await.unwrap());
        assert!(!h.verify("anything", "not a phc string").await.unwrap());
        assert!(!h.verify_dummy("correct horse battery").await.unwrap());
        // Salted: the same password hashes differently each time.
        assert_ne!(phc, h.hash("correct horse battery").await.unwrap());
    }

    #[test]
    fn length_rules() {
        assert!(validate_password("123456789").is_err());
        assert!(validate_password("1234567890").is_ok());
        assert!(validate_password("éééééééééé").is_ok()); // counted in characters
        assert!(validate_password(&"x".repeat(256)).is_ok());
        assert!(validate_password(&"x".repeat(257)).is_err());
        let err = validate_password("short").unwrap_err().to_string();
        assert!(err.contains("password"), "{err}");
    }
}
