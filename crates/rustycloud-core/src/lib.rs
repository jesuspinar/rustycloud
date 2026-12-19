//! rustycloud domain logic: configuration, accounts, authentication, storage, trash and quota.
//!
//! This crate has no HTTP types so it can be unit-tested on its own.
#![forbid(unsafe_code)]

pub mod auth;
pub mod clock;
pub mod config;
pub mod db;
pub mod error;
pub mod export;
pub mod quota;
pub mod shares;
pub mod storage;
pub mod trash;
pub mod users;

pub use error::{Error, Result};
