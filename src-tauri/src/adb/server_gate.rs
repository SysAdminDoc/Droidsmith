//! Keeps Droidsmith's own short adb clients out of a server restart.
//!
//! Any adb client starts a server when none answers. A device poll that lands
//! between a reviewed restart's `kill-server` and `start-server` therefore
//! starts a rival daemon, and the reviewed `start-server` fails with "could
//! not read ok from ADB Server" even though a server came up. The device
//! watcher hits that window reliably: its tracker connection drops at
//! `kill-server` and it polls `adb devices` right away.
//!
//! Short clients pass through this gate. A restart closes it, waits briefly
//! for clients already talking to the old server, runs its steps, and opens
//! it again; clients that arrive meanwhile wait for the new server.

use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

/// How long a client waits for a restart before running anyway. A restart is
/// three steps with 30 second timeouts each.
const CLIENT_WAIT: Duration = Duration::from_secs(100);
/// How long a restart waits for clients already talking to the old server.
/// A wedged server can hold a client until its own timeout, and recovery is
/// for exactly that case, so this stays short.
const DRAIN_WAIT: Duration = Duration::from_secs(5);

struct State {
    restarting: bool,
    clients: usize,
}

pub(crate) struct ServerGate {
    state: Mutex<State>,
    changed: Condvar,
}

static GATE: ServerGate = ServerGate::new();

/// Pass for one short adb client. Hold it until the client is done talking
/// to the server.
pub(crate) fn client() -> ClientPass<'static> {
    GATE.enter_client(CLIENT_WAIT)
}

/// Pass for a server restart. Hold it from `kill-server` until the new server
/// is started; never ask for a [`client`] pass on the same thread meanwhile.
pub(crate) fn restart() -> RestartPass<'static> {
    GATE.begin_restart(DRAIN_WAIT)
}

impl ServerGate {
    pub(crate) const fn new() -> Self {
        Self {
            state: Mutex::new(State {
                restarting: false,
                clients: 0,
            }),
            changed: Condvar::new(),
        }
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn enter_client(&self, max_wait: Duration) -> ClientPass<'_> {
        let (mut state, _) = self
            .changed
            .wait_timeout_while(self.lock(), max_wait, |state| state.restarting)
            .unwrap_or_else(PoisonError::into_inner);
        state.clients += 1;
        ClientPass { gate: self }
    }

    pub(crate) fn begin_restart(&self, drain: Duration) -> RestartPass<'_> {
        // One restart at a time; each is bounded by its own step timeouts.
        let mut state = self
            .changed
            .wait_while(self.lock(), |state| state.restarting)
            .unwrap_or_else(PoisonError::into_inner);
        state.restarting = true;
        drop(
            self.changed
                .wait_timeout_while(state, drain, |state| state.clients > 0)
                .unwrap_or_else(PoisonError::into_inner),
        );
        RestartPass { gate: self }
    }
}

pub(crate) struct ClientPass<'a> {
    gate: &'a ServerGate,
}

impl Drop for ClientPass<'_> {
    fn drop(&mut self) {
        let mut state = self.gate.lock();
        state.clients = state.clients.saturating_sub(1);
        drop(state);
        self.gate.changed.notify_all();
    }
}

pub(crate) struct RestartPass<'a> {
    gate: &'a ServerGate,
}

impl Drop for RestartPass<'_> {
    fn drop(&mut self) {
        self.gate.lock().restarting = false;
        self.gate.changed.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::sync::Arc;
    use std::time::Instant;

    const LONG: Duration = Duration::from_secs(10);

    #[test]
    fn clients_pass_while_no_restart_runs() {
        let gate = ServerGate::new();
        let started = Instant::now();
        let first = gate.enter_client(LONG);
        let second = gate.enter_client(LONG);
        assert!(started.elapsed() < Duration::from_secs(1));
        assert_eq!(gate.lock().clients, 2);
        drop((first, second));
        assert_eq!(gate.lock().clients, 0);
    }

    #[test]
    fn a_client_waits_for_the_restart_to_finish() {
        let gate = Arc::new(ServerGate::new());
        let restart = gate.begin_restart(LONG);
        let (sender, entered) = mpsc::channel();
        let waiting = Arc::clone(&gate);
        let client = std::thread::spawn(move || {
            let _pass = waiting.enter_client(LONG);
            sender.send(()).unwrap();
        });
        assert!(
            entered.recv_timeout(Duration::from_millis(300)).is_err(),
            "a client ran while the server was restarting"
        );
        drop(restart);
        entered
            .recv_timeout(LONG)
            .expect("the client never ran after the restart finished");
        client.join().unwrap();
    }

    #[test]
    fn a_restart_waits_for_clients_already_talking_to_the_server() {
        let gate = Arc::new(ServerGate::new());
        let pass = gate.enter_client(LONG);
        let (sender, began) = mpsc::channel();
        let restarting = Arc::clone(&gate);
        let restart = std::thread::spawn(move || {
            let _pass = restarting.begin_restart(LONG);
            sender.send(()).unwrap();
        });
        assert!(
            began.recv_timeout(Duration::from_millis(300)).is_err(),
            "the restart began while a client was still talking to the old server"
        );
        drop(pass);
        began
            .recv_timeout(LONG)
            .expect("the restart never began after the client left");
        restart.join().unwrap();
    }

    #[test]
    fn a_stuck_client_holds_a_restart_only_for_the_drain_limit() {
        let gate = ServerGate::new();
        let _stuck = gate.enter_client(LONG);
        let started = Instant::now();
        let _restart = gate.begin_restart(Duration::from_millis(200));
        let waited = started.elapsed();
        assert!(waited >= Duration::from_millis(200));
        assert!(waited < Duration::from_secs(5));
    }

    #[test]
    fn a_client_runs_anyway_once_its_wait_runs_out() {
        let gate = ServerGate::new();
        let _restart = gate.begin_restart(LONG);
        let started = Instant::now();
        let _pass = gate.enter_client(Duration::from_millis(200));
        assert!(started.elapsed() >= Duration::from_millis(200));
        assert_eq!(gate.lock().clients, 1);
    }

    #[test]
    fn restarts_take_turns() {
        let gate = Arc::new(ServerGate::new());
        let first = gate.begin_restart(LONG);
        let (sender, began) = mpsc::channel();
        let second_gate = Arc::clone(&gate);
        let second = std::thread::spawn(move || {
            let _pass = second_gate.begin_restart(LONG);
            sender.send(()).unwrap();
        });
        assert!(began.recv_timeout(Duration::from_millis(300)).is_err());
        drop(first);
        began
            .recv_timeout(LONG)
            .expect("the second restart never began");
        second.join().unwrap();
        assert!(!gate.lock().restarting);
    }
}
