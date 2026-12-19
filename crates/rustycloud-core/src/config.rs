//! Configuration: built-in defaults ← TOML file ← `RUSTYCLOUD_*` environment variables
//! (contracts/cli-and-config.md).

use std::fmt;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::str::FromStr;

use figment::Figment;
use figment::providers::{Env, Format, Serialized, Toml};
use ipnet::IpNet;
use serde::{Deserialize, Deserializer, Serialize};

pub const ENV_PREFIX: &str = "RUSTYCLOUD_";
pub const CONFIG_ENV: &str = "RUSTYCLOUD_CONFIG";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Config {
    /// Address and port to bind.
    pub listen: SocketAddr,
    /// Database and user files.
    pub data_dir: PathBuf,
    /// External URL, e.g. `https://cloud.example.com`. No trailing slash.
    #[serde(default, deserialize_with = "deserialize_public_url")]
    pub public_url: Option<String>,
    /// Peers whose `X-Forwarded-For` / `X-Forwarded-Proto` headers are trusted.
    #[serde(default, deserialize_with = "deserialize_proxies")]
    pub trusted_proxies: Vec<IpNet>,
    #[serde(default)]
    pub log: LogConfig,
    #[serde(default)]
    pub sharing: SharingConfig,
}

/// Public share links (spec 008 research R14).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct SharingConfig {
    /// When false, no links can be created and existing links stop working until it is turned
    /// back on. Link settings are kept.
    #[serde(default = "default_true")]
    pub public_links: bool,
}

impl Default for SharingConfig {
    fn default() -> Self {
        Self { public_links: true }
    }
}

fn default_true() -> bool {
    true
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct LogConfig {
    /// `error` … `trace`, or `RUST_LOG` directive syntax.
    pub level: String,
    pub format: LogFormat,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum LogFormat {
    Text,
    Json,
}

impl Default for LogConfig {
    fn default() -> Self {
        Self {
            level: "info".into(),
            format: LogFormat::Text,
        }
    }
}

impl Default for Config {
    fn default() -> Self {
        Self {
            listen: SocketAddr::from(([0, 0, 0, 0], 8080)),
            data_dir: PathBuf::from("./data"),
            public_url: None,
            trusted_proxies: Vec::new(),
            log: LogConfig::default(),
            sharing: SharingConfig::default(),
        }
    }
}

impl Config {
    /// Loads the configuration from the file chosen by the search order and the environment.
    pub fn load(explicit: Option<&Path>) -> Result<Self, ConfigError> {
        let file = config_file(explicit)?;
        Self::from_figment(&figment(file.as_deref()))
    }

    /// Extracts and validates a configuration from an assembled figment.
    pub fn from_figment(figment: &Figment) -> Result<Self, ConfigError> {
        let config: Config = figment
            .extract()
            .map_err(|e| ConfigError::Invalid(describe(&e)))?;
        config.validate()?;
        Ok(config)
    }

    fn validate(&self) -> Result<(), ConfigError> {
        if self.data_dir.as_os_str().is_empty() {
            return Err(ConfigError::Invalid("data_dir: must not be empty".into()));
        }
        if self.log.level.trim().is_empty() {
            return Err(ConfigError::Invalid("log.level: must not be empty".into()));
        }
        Ok(())
    }

    /// Whether `public_url` is an `https://` URL.
    pub fn public_url_is_https(&self) -> bool {
        self.public_url
            .as_deref()
            .is_some_and(|u| u.starts_with("https://"))
    }

    /// The base URL used in log hints: `public_url`, or `http://<listen>`.
    pub fn display_url(&self) -> String {
        match &self.public_url {
            Some(url) => url.clone(),
            None => format!("http://{}", self.listen),
        }
    }

    /// Whether `ip` is one of `trusted_proxies`.
    pub fn is_trusted_proxy(&self, ip: IpAddr) -> bool {
        self.trusted_proxies.iter().any(|net| net.contains(&ip))
    }
}

/// Defaults ← TOML file (if any) ← environment.
pub fn figment(file: Option<&Path>) -> Figment {
    let mut figment = Figment::from(Serialized::defaults(Config::default()));
    if let Some(file) = file {
        figment = figment.merge(Toml::file_exact(file));
    }
    figment.merge(Env::prefixed(ENV_PREFIX).split("__").ignore(&["config"]))
}

/// `--config`, else `$RUSTYCLOUD_CONFIG`, else `./rustycloud.toml`, else
/// `/etc/rustycloud/rustycloud.toml`. An explicitly named file must exist.
fn config_file(explicit: Option<&Path>) -> Result<Option<PathBuf>, ConfigError> {
    let named = explicit.map(Path::to_path_buf).or_else(|| {
        std::env::var_os(CONFIG_ENV)
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
    });
    if let Some(path) = named {
        if !path.is_file() {
            return Err(ConfigError::Unreadable(path));
        }
        return Ok(Some(path));
    }
    Ok(["./rustycloud.toml", "/etc/rustycloud/rustycloud.toml"]
        .into_iter()
        .map(PathBuf::from)
        .find(|p| p.is_file()))
}

/// A figment error rendered with the offending key and where its value came from.
fn describe(err: &figment::Error) -> String {
    err.clone()
        .into_iter()
        .map(|e| {
            let key = if e.path.is_empty() {
                "configuration".to_string()
            } else {
                e.path.join(".")
            };
            let source = e
                .metadata
                .as_ref()
                .map(|m| match &m.source {
                    Some(src) => format!(" (from {} {src})", m.name),
                    None => format!(" (from {})", m.name),
                })
                .unwrap_or_default();
            format!("{key}: {}{source}", e.kind)
        })
        .collect::<Vec<_>>()
        .join("; ")
}

#[derive(Debug, thiserror::Error)]
pub enum ConfigError {
    #[error("cannot read configuration file {}", .0.display())]
    Unreadable(PathBuf),
    #[error("invalid configuration: {0}")]
    Invalid(String),
}

fn deserialize_public_url<'de, D: Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    let Some(raw) = Option::<String>::deserialize(d)? else {
        return Ok(None);
    };
    let url = raw.trim().trim_end_matches('/').to_string();
    if url.is_empty() {
        return Ok(None);
    }
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
        .ok_or_else(|| serde::de::Error::custom("must start with http:// or https://"))?;
    if rest.is_empty() || rest.contains(char::is_whitespace) {
        return Err(serde::de::Error::custom(
            "must name a host, e.g. https://cloud.example.com",
        ));
    }
    Ok(Some(url))
}

/// Accepts plain IPs (`127.0.0.1`) as well as CIDRs (`10.0.0.0/8`).
fn deserialize_proxies<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<IpNet>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum OneOrMany {
        One(String),
        Many(Vec<String>),
    }
    let items = match OneOrMany::deserialize(d)? {
        OneOrMany::One(s) => s.split(',').map(str::to_string).collect(),
        OneOrMany::Many(v) => v,
    };
    items
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| {
            IpNet::from_str(s)
                .or_else(|_| IpAddr::from_str(s).map(IpNet::from))
                .map_err(|_| {
                    serde::de::Error::custom(format!("`{s}` is not an IP address or CIDR range"))
                })
        })
        .collect()
}

impl fmt::Display for LogFormat {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            LogFormat::Text => "text",
            LogFormat::Json => "json",
        })
    }
}

#[cfg(test)]
#[allow(clippy::result_large_err)] // figment::Jail closures return figment::Error
mod tests {
    use super::*;
    use figment::Jail;

    #[test]
    fn defaults_without_file_or_env() {
        Jail::expect_with(|_| {
            let c = Config::from_figment(&figment(None)).unwrap();
            assert_eq!(c, Config::default());
            assert_eq!(c.listen.to_string(), "0.0.0.0:8080");
            assert_eq!(c.data_dir, PathBuf::from("./data"));
            assert_eq!(c.log.level, "info");
            assert_eq!(c.log.format, LogFormat::Text);
            Ok(())
        });
    }

    #[test]
    fn file_then_env_override() {
        Jail::expect_with(|jail| {
            jail.create_file(
                "rustycloud.toml",
                r#"
                listen = "127.0.0.1:9000"
                data_dir = "/srv/rc"
                public_url = "https://cloud.example.com/"
                trusted_proxies = ["127.0.0.1", "10.0.0.0/8"]
                [log]
                format = "json"
                "#,
            )?;
            jail.set_env("RUSTYCLOUD_LOG__LEVEL", "debug");
            jail.set_env("RUSTYCLOUD_LISTEN", "127.0.0.1:9001");
            jail.set_env("RUSTYCLOUD_CONFIG", "rustycloud.toml");
            let c = Config::load(None).unwrap();
            assert_eq!(c.listen.to_string(), "127.0.0.1:9001");
            assert_eq!(c.data_dir, PathBuf::from("/srv/rc"));
            assert_eq!(c.public_url.as_deref(), Some("https://cloud.example.com"));
            assert!(c.public_url_is_https());
            assert_eq!(c.log.level, "debug");
            assert_eq!(c.log.format, LogFormat::Json);
            assert!(c.is_trusted_proxy("127.0.0.1".parse().unwrap()));
            assert!(c.is_trusted_proxy("10.1.2.3".parse().unwrap()));
            assert!(!c.is_trusted_proxy("192.168.1.1".parse().unwrap()));
            Ok(())
        });
    }

    #[test]
    fn errors_name_the_key() {
        Jail::expect_with(|jail| {
            jail.set_env("RUSTYCLOUD_LISTEN", "not-an-address");
            let err = Config::from_figment(&figment(None))
                .unwrap_err()
                .to_string();
            assert!(err.contains("listen"), "{err}");
            Ok(())
        });
        Jail::expect_with(|jail| {
            jail.create_file("c.toml", "public_url = \"ftp://x\"")?;
            let err = Config::load(Some(Path::new("c.toml")))
                .unwrap_err()
                .to_string();
            assert!(err.contains("public_url"), "{err}");
            Ok(())
        });
        Jail::expect_with(|jail| {
            jail.create_file("c.toml", "trusted_proxies = [\"nope\"]")?;
            let err = Config::load(Some(Path::new("c.toml")))
                .unwrap_err()
                .to_string();
            assert!(err.contains("trusted_proxies"), "{err}");
            Ok(())
        });
        Jail::expect_with(|jail| {
            jail.create_file("c.toml", "lisen = \"127.0.0.1:1\"")?;
            let err = Config::load(Some(Path::new("c.toml")))
                .unwrap_err()
                .to_string();
            assert!(err.contains("lisen"), "{err}");
            Ok(())
        });
    }

    // Spec 008 research R14.
    #[test]
    fn sharing_switch() {
        Jail::expect_with(|_| {
            assert!(
                Config::from_figment(&figment(None))
                    .unwrap()
                    .sharing
                    .public_links
            );
            Ok(())
        });
        Jail::expect_with(|jail| {
            jail.create_file("c.toml", "[sharing]\npublic_links = false")?;
            let c = Config::load(Some(Path::new("c.toml"))).unwrap();
            assert!(!c.sharing.public_links);
            Ok(())
        });
        Jail::expect_with(|jail| {
            jail.set_env("RUSTYCLOUD_SHARING__PUBLIC_LINKS", "false");
            let c = Config::from_figment(&figment(None)).unwrap();
            assert!(!c.sharing.public_links);
            Ok(())
        });
        Jail::expect_with(|jail| {
            jail.create_file("c.toml", "[sharing]\npublic_link = false")?;
            let err = Config::load(Some(Path::new("c.toml")))
                .unwrap_err()
                .to_string();
            assert!(err.contains("public_link"), "{err}");
            Ok(())
        });
    }

    #[test]
    fn missing_explicit_file_is_an_error() {
        Jail::expect_with(|_| {
            let err = Config::load(Some(Path::new("nope.toml"))).unwrap_err();
            assert!(matches!(err, ConfigError::Unreadable(_)));
            Ok(())
        });
    }
}
