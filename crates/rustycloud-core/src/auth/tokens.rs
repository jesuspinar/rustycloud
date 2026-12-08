//! Server-generated secrets and their SHA-256 hashes (research R6, constitution Principle IV).

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

/// Crockford base32 in lower case: no `i`, `l`, `o` or `u`, so secrets read back unambiguously.
const APP_PASSWORD_ALPHABET: &[u8; 32] = b"0123456789abcdefghjkmnpqrstvwxyz";
const APP_PASSWORD_GROUPS: usize = 6;
const APP_PASSWORD_GROUP_LEN: usize = 5;

/// A 256-bit random token, base64url without padding (43 characters).
pub fn random_token() -> String {
    let mut bytes = [0u8; 32];
    rand::fill(&mut bytes[..]);
    URL_SAFE_NO_PAD.encode(bytes)
}

/// A new session token (256 bits).
pub fn new_session_token() -> String {
    random_token()
}

/// A new app password: 30 characters from a 32-character alphabet (150 bits), as six groups of
/// five joined by `-`, e.g. `k3j9q-x8m2p-a7c4d-z5w1e-h6t0r-b2n8v`.
pub fn new_app_password() -> String {
    let mut bytes = [0u8; APP_PASSWORD_GROUPS * APP_PASSWORD_GROUP_LEN];
    rand::fill(&mut bytes[..]);
    let chars: Vec<char> = bytes
        // 256 is a multiple of 32, so masking keeps the choice uniform.
        .map(|b| char::from(APP_PASSWORD_ALPHABET[usize::from(b & 31)]))
        .to_vec();
    chars
        .chunks(APP_PASSWORD_GROUP_LEN)
        .map(|g| g.iter().collect::<String>())
        .collect::<Vec<_>>()
        .join("-")
}

/// SHA-256 of a secret, as stored in the database.
pub fn hash_token(token: &str) -> [u8; 32] {
    Sha256::digest(token.as_bytes()).into()
}

/// Constant-time equality for secrets of equal length.
pub fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && bool::from(a.ct_eq(b))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_tokens_are_256_bit_base64url() {
        let t = new_session_token();
        assert_eq!(t.len(), 43);
        assert_eq!(URL_SAFE_NO_PAD.decode(&t).unwrap().len(), 32);
        assert!(
            t.chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        );
        assert_ne!(t, new_session_token());
    }

    #[test]
    fn app_passwords_have_the_documented_format() {
        let p = new_app_password();
        assert_eq!(p.len(), 35);
        let groups: Vec<&str> = p.split('-').collect();
        assert_eq!(groups.len(), 6);
        for g in groups {
            assert_eq!(g.len(), 5);
            assert!(g.bytes().all(|b| APP_PASSWORD_ALPHABET.contains(&b)));
        }
        assert_ne!(p, new_app_password());
    }

    #[test]
    fn app_password_alphabet_is_32_distinct_chars() {
        let mut v = APP_PASSWORD_ALPHABET.to_vec();
        v.sort_unstable();
        v.dedup();
        assert_eq!(v.len(), 32);
    }

    #[test]
    fn hashing_is_deterministic() {
        assert_eq!(hash_token("abc"), hash_token("abc"));
        assert_ne!(hash_token("abc"), hash_token("abd"));
        // Known SHA-256 test vector.
        assert_eq!(hash_token("abc")[..4], [0xba, 0x78, 0x16, 0xbf],);
        assert!(ct_eq(b"same", b"same"));
        assert!(!ct_eq(b"same", b"diff"));
        assert!(!ct_eq(b"short", b"longer"));
    }
}
