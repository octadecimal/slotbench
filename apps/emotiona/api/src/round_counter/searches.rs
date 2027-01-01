//! The paid-round searches of this process, by account and the ID its client
//! chose, so a search can be cancelled when closing its request does not reach
//! the server. Nothing here is persisted.

use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use serde::Serialize;

/// Searches that are not running, kept per account for early and late cancels.
const KEPT_PER_ACCOUNT: usize = 64;
const KEPT_FOR: Duration = Duration::from_secs(600);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Outcome {
    /// The search has stored nothing and never will.
    Stopped,
    /// The run was stored before the cancellation arrived.
    Saved,
    /// No run is known by this ID, so one may have been stored and forgotten.
    Unknown,
}

/// One search. Its lock orders cancellation against the run's one write.
#[derive(Default)]
pub(super) struct Search {
    stop: AtomicBool,
    saved: Mutex<bool>,
}

impl Search {
    pub(super) fn stopped(&self) -> bool {
        self.stop.load(Ordering::Relaxed)
    }

    /// Runs `write` unless the search was cancelled first. A cancel that arrives
    /// during the write waits for it and learns that the run was stored.
    pub(super) fn commit<E>(
        &self,
        cancelled: impl FnOnce() -> E,
        write: impl FnOnce() -> Result<(), E>,
    ) -> Result<(), E> {
        let mut saved = self.saved.lock().unwrap_or_else(PoisonError::into_inner);
        if self.stopped() {
            return Err(cancelled());
        }
        write()?;
        *saved = true;
        Ok(())
    }

    /// Blocks while the run is being written.
    pub(super) fn cancel(&self) -> Outcome {
        let saved = self.saved.lock().unwrap_or_else(PoisonError::into_inner);
        if *saved {
            return Outcome::Saved;
        }
        self.stop.store(true, Ordering::Relaxed);
        Outcome::Stopped
    }
}

/// When a search stopped running, or was cancelled before it ran. `order`
/// tells apart two that the clock cannot.
#[derive(Clone, Copy)]
struct Kept {
    at: Instant,
    order: u64,
}

#[derive(Clone, Copy)]
enum Phase {
    /// Cancelled before its run arrived.
    Early(Kept),
    Running,
    Ended(Kept),
}

type Key = (i64, String);

#[derive(Default)]
struct Entries {
    searches: HashMap<Key, (Arc<Search>, Phase)>,
    /// The order of the next search to be kept.
    next: u64,
}

impl Entries {
    fn kept(&mut self, at: Instant) -> Kept {
        let order = self.next;
        self.next += 1;
        Kept { at, order }
    }
}

/// History lives as long as the process and is bounded, so an ID that is not
/// here may still belong to a run that was stored.
#[derive(Default)]
pub(crate) struct Searches(Mutex<Entries>);

/// A search that its run holds. Dropping it records that the run has ended.
pub(super) struct Running {
    pub(super) search: Arc<Search>,
    registered: Option<(Arc<Searches>, Key)>,
}

impl Drop for Running {
    fn drop(&mut self) {
        if let Some((searches, key)) = self.registered.take() {
            let mut entries = searches.entries();
            let now = Instant::now();
            let ended = Phase::Ended(entries.kept(now));
            if let Some((_, phase)) = entries.searches.get_mut(&key) {
                *phase = ended;
            }
            prune(&mut entries, key.0, now);
        }
    }
}

impl Searches {
    fn entries(&self) -> std::sync::MutexGuard<'_, Entries> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Registers a run. A run without an ID cannot be cancelled by name. Returns
    /// `None` when the ID already belongs to another run.
    pub(super) fn start(self: &Arc<Self>, account: i64, id: Option<&str>) -> Option<Running> {
        let Some(id) = id else {
            return Some(Running {
                search: Arc::default(),
                registered: None,
            });
        };
        let key = (account, id.to_owned());
        let mut entries = self.entries();
        prune(&mut entries, account, Instant::now());
        let search = match entries.searches.get(&key) {
            None => Arc::default(),
            Some((search, Phase::Early(_))) => Arc::clone(search),
            Some(_) => return None,
        };
        entries
            .searches
            .insert(key.clone(), (Arc::clone(&search), Phase::Running));
        Some(Running {
            search,
            registered: Some((Arc::clone(self), key)),
        })
    }

    /// Cancels the account's search, or the run that arrives with this ID later.
    /// Only a run that has arrived gets an answer about what it stored. Blocks
    /// while that run is being written.
    pub(super) fn cancel(&self, account: i64, id: &str) -> Outcome {
        self.cancel_at(account, id, Instant::now())
    }

    fn cancel_at(&self, account: i64, id: &str, now: Instant) -> Outcome {
        let key = (account, id.to_owned());
        let search = {
            let mut entries = self.entries();
            prune(&mut entries, account, now);
            match entries.searches.get(&key) {
                Some((_, Phase::Early(_))) => return Outcome::Unknown,
                Some((search, _)) => Arc::clone(search),
                None => {
                    // Stopped before the registry is unlocked, so the run that
                    // takes this entry over sees it.
                    let search = Arc::<Search>::default();
                    search.stop.store(true, Ordering::Relaxed);
                    let early = Phase::Early(entries.kept(now));
                    entries.searches.insert(key, (search, early));
                    prune(&mut entries, account, now);
                    return Outcome::Unknown;
                }
            }
        };
        // The registry is unlocked, so a write holds up only its own cancel.
        search.cancel()
    }
}

/// Forgets what has been kept too long, then what the account has beyond its
/// limit: ended runs before early cancels, oldest first. Running searches stay,
/// as the run slots bound them.
fn prune(entries: &mut Entries, account: i64, now: Instant) {
    let kept = |phase: &Phase| match phase {
        Phase::Early(kept) => Some((true, *kept)),
        Phase::Ended(kept) => Some((false, *kept)),
        Phase::Running => None,
    };
    entries.searches.retain(|_, (_, phase)| {
        kept(phase).is_none_or(|(_, kept)| now.saturating_duration_since(kept.at) < KEPT_FOR)
    });
    let mut excess: Vec<_> = entries
        .searches
        .iter()
        .filter(|(key, _)| key.0 == account)
        .filter_map(|(key, (_, phase))| {
            kept(phase).map(|(early, kept)| ((early, kept.order), key.clone()))
        })
        .collect();
    if excess.len() > KEPT_PER_ACCOUNT {
        excess.sort();
        for (_, key) in &excess[..excess.len() - KEPT_PER_ACCOUNT] {
            entries.searches.remove(key);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::{sync::mpsc, thread};

    use super::*;

    #[test]
    fn a_cancel_during_the_write_waits_and_learns_that_the_run_was_stored() {
        let searches = Arc::new(Searches::default());
        let running = searches.start(1, Some("a")).unwrap();
        let (writing, started) = mpsc::channel();
        let (release, released) = mpsc::channel::<()>();
        let run = thread::spawn(move || {
            running.search.commit(
                || (),
                || {
                    writing.send(()).unwrap();
                    released.recv().unwrap();
                    Ok(())
                },
            )
        });
        started.recv().unwrap();
        let (answered, answer) = mpsc::channel();
        let cancel = {
            let searches = searches.clone();
            thread::spawn(move || answered.send(searches.cancel(1, "a")).unwrap())
        };
        assert!(answer.recv_timeout(Duration::from_millis(200)).is_err());
        release.send(()).unwrap();
        assert_eq!(answer.recv().unwrap(), Outcome::Saved);
        assert_eq!(run.join().unwrap(), Ok(()));
        cancel.join().unwrap();
    }

    #[test]
    fn a_cancelled_search_never_writes() {
        let searches = Arc::new(Searches::default());
        let running = searches.start(1, Some("a")).unwrap();
        assert_eq!(searches.cancel(1, "a"), Outcome::Stopped);
        let mut wrote = false;
        let result = running.search.commit(
            || "cancelled",
            || {
                wrote = true;
                Ok(())
            },
        );
        assert_eq!((result, wrote), (Err("cancelled"), false));
    }

    #[test]
    fn kept_searches_are_bounded_per_account_and_running_ones_stay() {
        let searches = Arc::new(Searches::default());
        let running = searches.start(1, Some("running")).unwrap();
        searches.cancel(2, "other");
        for index in 0..KEPT_PER_ACCOUNT * 2 {
            searches.cancel(1, &index.to_string());
        }
        assert_eq!(searches.entries().searches.len(), KEPT_PER_ACCOUNT + 2);
        assert!(searches.start(1, Some("running")).is_none());
        drop(running);
        assert_eq!(searches.entries().searches.len(), KEPT_PER_ACCOUNT + 1);

        let mut entries = searches.entries();
        prune(&mut entries, 1, Instant::now() + KEPT_FOR);
        assert!(entries.searches.is_empty());
    }

    #[test]
    fn a_cancel_with_no_run_to_go_by_is_never_confirmed() {
        let searches = Arc::new(Searches::default());
        // Never seen, then repeated while its run is still to come.
        assert_eq!(searches.cancel(1, "early"), Outcome::Unknown);
        assert_eq!(searches.cancel(1, "early"), Outcome::Unknown);
        let running = searches.start(1, Some("early")).unwrap();
        assert!(running.search.stopped());
        assert_eq!(searches.cancel(1, "early"), Outcome::Stopped);

        // A saved run that a restart or its age has forgotten.
        let running = searches.start(1, Some("saved")).unwrap();
        running.search.commit(|| (), || Ok(())).unwrap();
        drop(running);
        assert_eq!(searches.cancel(1, "saved"), Outcome::Saved);
        assert_eq!(searches.cancel(2, "saved"), Outcome::Unknown);
        assert_eq!(
            Searches::default().cancel(1, "saved"),
            Outcome::Unknown,
            "after a restart"
        );
        assert_eq!(
            searches.cancel_at(1, "saved", Instant::now() + KEPT_FOR),
            Outcome::Unknown,
            "after it expired"
        );
    }

    #[test]
    fn the_newest_early_cancel_outlasts_a_tie_in_time() {
        let searches = Arc::new(Searches::default());
        let now = Instant::now();
        // The newest sorts first by name.
        for index in (0..=KEPT_PER_ACCOUNT).rev() {
            searches.cancel_at(1, &format!("{index:03}"), now);
        }
        let running = searches.start(1, Some("000")).unwrap();
        assert!(running.search.stopped());
    }

    #[test]
    fn ended_runs_are_forgotten_before_early_cancels() {
        let searches = Arc::new(Searches::default());
        searches.cancel(1, "early");
        for index in 0..KEPT_PER_ACCOUNT * 2 {
            drop(searches.start(1, Some(&index.to_string())).unwrap());
        }
        assert_eq!(searches.entries().searches.len(), KEPT_PER_ACCOUNT);
        assert!(searches.start(1, Some("early")).unwrap().search.stopped());
    }
}
