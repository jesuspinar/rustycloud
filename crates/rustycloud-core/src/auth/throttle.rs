//! Throttling of failed sign-in attempts per client IP (research R7, FR-019).
//!
//! Only failures are counted, and only by client IP: one device with a revoked app password
//! cannot lock its owner out elsewhere. Web sign-in and WebDAV have separate limiters.

use std::collections::HashMap;
use std::net::IpAddr;
use std::num::NonZeroU32;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use governor::clock::{Clock as _, DefaultClock};
use governor::middleware::StateInformationMiddleware;
use governor::state::keyed::DefaultKeyedStateStore;
use governor::{Quota, RateLimiter};

pub const MAX_FAILURES: u32 = 10;
pub const WINDOW: Duration = Duration::from_mins(15);

type Limiter =
    RateLimiter<IpAddr, DefaultKeyedStateStore<IpAddr>, DefaultClock, StateInformationMiddleware>;

/// Counts failed attempts per IP with GCRA: a burst of `max` failures, then one more per
/// `window / max`.
pub struct FailureLimiter {
    limiter: Limiter,
    clock: DefaultClock,
    /// IPs that have used up their failures, and until when. Checked before credentials are.
    blocked: Mutex<HashMap<IpAddr, Instant>>,
    replenish: Duration,
}

impl FailureLimiter {
    pub fn new(max_failures: u32, window: Duration) -> Self {
        let max = NonZeroU32::new(max_failures).expect("max_failures must be positive");
        let replenish = window / max_failures;
        let quota = Quota::with_period(replenish)
            .expect("period must be positive")
            .allow_burst(max);
        let clock = DefaultClock::default();
        Self {
            limiter: RateLimiter::dashmap_with_clock(quota, clock.clone())
                .with_middleware::<StateInformationMiddleware>(),
            clock,
            blocked: Mutex::default(),
            replenish,
        }
    }

    /// `Err(retry_after)` when `ip` is over the limit. Call before checking credentials.
    pub fn check(&self, ip: IpAddr) -> Result<(), Duration> {
        let mut blocked = self.blocked.lock().expect("throttle lock poisoned");
        match blocked.get(&ip) {
            Some(until) => {
                let now = Instant::now();
                if *until > now {
                    Err(*until - now)
                } else {
                    blocked.remove(&ip);
                    Ok(())
                }
            }
            None => Ok(()),
        }
    }

    /// Records one failed attempt. Returns `Some(retry_after)` once `ip` has no attempts left.
    pub fn record_failure(&self, ip: IpAddr) -> Option<Duration> {
        let wait = match self.limiter.check_key(&ip) {
            Ok(state) if state.remaining_burst_capacity() > 0 => return None,
            Ok(_) => self.replenish,
            Err(not_until) => not_until.wait_time_from(self.clock.now()),
        };
        let wait = wait.max(Duration::from_secs(1));
        self.blocked
            .lock()
            .expect("throttle lock poisoned")
            .insert(ip, Instant::now() + wait);
        Some(wait)
    }

    /// Drops state for IPs that have been quiet long enough. Called periodically.
    pub fn prune(&self) {
        self.limiter.retain_recent();
        let now = Instant::now();
        self.blocked
            .lock()
            .expect("throttle lock poisoned")
            .retain(|_, until| *until > now);
    }
}

/// The independent limiters: web sign-in and WebDAV (research R7), and public share links
/// (spec 008 research R6: unknown or inactive links and wrong link passwords).
pub struct Throttles {
    pub web: FailureLimiter,
    pub dav: FailureLimiter,
    pub share: FailureLimiter,
}

impl Default for Throttles {
    fn default() -> Self {
        Self {
            web: FailureLimiter::new(MAX_FAILURES, WINDOW),
            dav: FailureLimiter::new(MAX_FAILURES, WINDOW),
            share: FailureLimiter::new(MAX_FAILURES, WINDOW),
        }
    }
}

impl Throttles {
    pub fn prune(&self) {
        self.web.prune();
        self.dav.prune();
        self.share.prune();
    }
}

/// `Retry-After` in whole seconds, rounded up.
pub fn retry_after_secs(wait: Duration) -> u64 {
    wait.as_secs() + u64::from(wait.subsec_nanos() > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    #[test]
    fn blocks_after_ten_failures_per_ip() {
        let l = FailureLimiter::new(10, WINDOW);
        let a = ip("192.0.2.1");
        for _ in 0..9 {
            assert!(l.check(a).is_ok());
            assert_eq!(l.record_failure(a), None);
        }
        assert!(l.check(a).is_ok());
        let wait = l
            .record_failure(a)
            .expect("10th failure uses the last attempt");
        assert!(wait <= Duration::from_secs(90) && wait >= Duration::from_secs(1));
        let retry = l.check(a).unwrap_err();
        assert!(retry_after_secs(retry) >= 1);
        // Another IP is unaffected.
        assert!(l.check(ip("192.0.2.2")).is_ok());
    }

    #[test]
    fn limiters_are_independent() {
        let t = Throttles::default();
        let a = ip("198.51.100.7");
        for _ in 0..10 {
            t.dav.record_failure(a);
        }
        assert!(t.dav.check(a).is_err());
        assert!(t.web.check(a).is_ok());
        assert!(t.share.check(a).is_ok());
        let b = ip("198.51.100.8");
        for _ in 0..10 {
            t.share.record_failure(b);
        }
        assert!(t.share.check(b).is_err());
        assert!(t.web.check(b).is_ok());
        assert!(t.dav.check(b).is_ok());
    }

    #[test]
    fn unblocks_after_the_wait() {
        let l = FailureLimiter::new(2, Duration::from_millis(200));
        let a = ip("203.0.113.9");
        l.record_failure(a);
        assert!(l.record_failure(a).is_some());
        assert!(l.check(a).is_err());
        std::thread::sleep(Duration::from_millis(1100));
        assert!(l.check(a).is_ok());
        l.prune();
    }

    #[test]
    fn retry_after_rounds_up() {
        assert_eq!(retry_after_secs(Duration::from_millis(1)), 1);
        assert_eq!(retry_after_secs(Duration::from_secs(90)), 90);
        assert_eq!(retry_after_secs(Duration::from_millis(89_001)), 90);
    }
}
