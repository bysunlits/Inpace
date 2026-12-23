use crate::{
    config::AuthConfig,
    error::{Error, Result},
};
use axum::http::{HeaderMap, HeaderValue, header};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use std::time::{SystemTime, UNIX_EPOCH};
use subtle::ConstantTimeEq;

type HmacSha256 = Hmac<Sha256>;

pub const SESSION_COOKIE_NAME: &str = "inpace_session";

#[derive(Clone, Debug)]
pub struct Actor {
    pub name: String,
}

#[derive(Clone)]
pub struct Auth {
    token_hash: Option<[u8; 32]>,
    cookie_key: [u8; 32],
    secure_cookie: bool,
    cookie_ttl_secs: u64,
    allow_unauthenticated: bool,
}

impl Auth {
    pub fn from_config(cfg: &AuthConfig) -> Self {
        let token_hash = cfg.token.as_deref().map(sha256_bytes);
        let cookie_key = if let Some(secret) = cfg.cookie_secret.as_deref() {
            sha256_bytes(secret)
        } else if let Some(token) = cfg.token.as_deref() {
            sha256_bytes(&format!("inpace-cookie-key:{token}"))
        } else {
            sha256_bytes("inpace-dev-ephemeral-cookie-key")
        };
        Self {
            token_hash,
            cookie_key,
            secure_cookie: cfg.secure_cookie,
            cookie_ttl_secs: cfg.cookie_ttl_secs,
            allow_unauthenticated: cfg.allow_unauthenticated,
        }
    }

    pub fn is_enabled(&self) -> bool {
        self.token_hash.is_some()
    }

    pub fn verify_token(&self, candidate: &str) -> bool {
        let Some(expected) = &self.token_hash else {
            return self.allow_unauthenticated;
        };
        let actual = sha256_bytes(candidate);
        bool::from(expected.ct_eq(&actual))
    }

    pub fn authenticate(&self, headers: &HeaderMap) -> Result<Actor> {
        if self.token_hash.is_none() {
            if self.allow_unauthenticated {
                return Ok(Actor {
                    name: "local".to_owned(),
                });
            }
            return Err(Error::Unauthorized);
        }

        if let Some(auth_val) = headers.get(header::AUTHORIZATION) {
            let text = auth_val.to_str().map_err(|_| Error::Unauthorized)?;
            let (scheme, token) = text.split_once(' ').ok_or(Error::Unauthorized)?;
            if !scheme.eq_ignore_ascii_case("Bearer") || !self.verify_token(token.trim()) {
                return Err(Error::Unauthorized);
            }
            return Ok(Actor {
                name: "client".to_owned(),
            });
        }

        if self.verify_cookie(headers) {
            return Ok(Actor {
                name: "web".to_owned(),
            });
        }

        Err(Error::Unauthorized)
    }

    pub fn issue_session_cookie(&self) -> Result<HeaderValue> {
        let now_secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock after UNIX_EPOCH")
            .as_secs();
        let exp = now_secs.saturating_add(self.cookie_ttl_secs);
        let payload = format!("v1.{exp}");
        let sig = self.sign(&payload);
        let cookie_val = format!("{payload}.{sig}");
        let secure = if self.secure_cookie { "; Secure" } else { "" };
        let header_str = format!(
            "{SESSION_COOKIE_NAME}={cookie_val}; Path=/; HttpOnly; SameSite=Lax; Max-Age={}{secure}",
            self.cookie_ttl_secs
        );
        HeaderValue::from_str(&header_str)
            .map_err(|e| Error::Internal(anyhow::anyhow!("invalid Set-Cookie header: {e}")))
    }

    pub fn clear_session_cookie(&self) -> HeaderValue {
        let secure = if self.secure_cookie { "; Secure" } else { "" };
        HeaderValue::from_str(&format!(
            "{SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0{secure}"
        ))
        .expect("valid clear cookie header")
    }

    fn verify_cookie(&self, headers: &HeaderMap) -> bool {
        let Some(cookie_header) = headers.get(header::COOKIE).and_then(|v| v.to_str().ok()) else {
            return false;
        };
        let Some(value) = cookie_header.split(';').find_map(|pair| {
            let (k, v) = pair.trim().split_once('=')?;
            (k == SESSION_COOKIE_NAME).then_some(v.trim())
        }) else {
            return false;
        };

        let mut parts = value.split('.');
        let (Some("v1"), Some(exp_str), Some(sig), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return false;
        };
        let Ok(exp) = exp_str.parse::<u64>() else {
            return false;
        };
        let now_secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        if now_secs >= exp {
            return false;
        }
        let payload = format!("v1.{exp}");
        let expected_sig = self.sign(&payload);
        bool::from(expected_sig.as_bytes().ct_eq(sig.as_bytes()))
    }

    fn sign(&self, payload: &str) -> String {
        let mut mac = HmacSha256::new_from_slice(&self.cookie_key).expect("HMAC accepts any key");
        mac.update(payload.as_bytes());
        let bytes = mac.finalize().into_bytes();
        URL_SAFE_NO_PAD.encode(bytes)
    }
}

fn sha256_bytes(value: &str) -> [u8; 32] {
    let digest = Sha256::digest(value.as_bytes());
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}
