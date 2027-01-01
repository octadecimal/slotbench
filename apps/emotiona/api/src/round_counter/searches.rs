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

/// Searches that are not running, kept per account for repeated and late cancels.
const KEPT_PER_ACCOUNT: usize = 64;
const KEPT_FOR: Duration = Duration::from_secs(600);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Outcome {
    /// The search has stored nothing and never will.
    Stopped,
    /// The run was stored before the cancellation arrived.
    Saved,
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

#[derive(Clone, Copy)]
enum Phase {
    /// Cancelled before its run arrived.
    Early(Instant),
    Running,
    Ended(Instant),
}

type Key = (i64, String);
type Entries = HashMap<Key, (Arc<Search>, Phase)>;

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
            if let Some((_, phase)) = entries.get_mut(&key) {
                *phase = Phase::Ended(Instant::now());
            }
            prune(&mut entries, key.0, Instant::now());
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
        let search = match entries.get(&key) {
            None => Arc::default(),
            Some((search, Phase::Early(_))) => Arc::clone(search),
            Some(_) => return None,
        };
        entries.insert(key.clone(), (Arc::clone(&search), Phase::Running));
        Some(Running {
            search,
            registered: Some((Arc::clone(self), key)),
        })
    }

    /// Cancels the account's search, or the run that arrives with this ID later.
    /// Blocks while that search is writing its run.
    pub(super) fn cancel(&self, account: i64, id: &str) -> Outcome {
        let search = {
            let mut entries = self.entries();
            let (search, _) = entries
                .entry((account, id.to_owned()))
                .or_insert_with(|| (Arc::default(), Phase::Early(Instant::now())));
            let search = Arc::clone(search);
            prune(&mut entries, account, Instant::now());
            search
        };
        // The registry is unlocked, so a write holds up only its own cancel.
        search.cancel()
    }
}

/// Forgets what has been kept too long, then the account's oldest beyond its
/// limit. Running searches stay: the run slots bound them.
fn prune(entries: &mut Entries, account: i64, now: Instant) {
    let since = |phase: &Phase| match phase {
        Phase::Early(at) | Phase::Ended(at) => Some(*at),
        Phase::Running => None,
    };
    entries.retain(|_, (_, phase)| {
        since(phase).is_none_or(|at| now.saturating_duration_since(at) < KEPT_FOR)
    });
    let mut kept: Vec<_> = entries
        .iter()
        .filter(|(key, _)| key.0 == account)
        .filter_map(|(key, (_, phase))| since(phase).map(|at| (at, key.clone())))
        .collect();
    if kept.len() > KEPT_PER_ACCOUNT {
        kept.sort();
        for (_, key) in &kept[..kept.len() - KEPT_PER_ACCOUNT] {
            entries.remove(key);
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
        assert_eq!(searches.entries().len(), KEPT_PER_ACCOUNT + 2);
        assert!(searches.start(1, Some("running")).is_none());
        drop(running);
        assert_eq!(searches.entries().len(), KEPT_PER_ACCOUNT + 1);

        let mut entries = searches.entries();
        prune(&mut entries, 1, Instant::now() + KEPT_FOR);
        assert!(entries.is_empty());
    }
}
