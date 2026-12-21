use super::*;
use serde_json::json;

fn on(id: &str) -> Input<'static> {
    Input::Request { id: id.to_string(), enabled: true }
}
fn off(id: &str) -> Input<'static> {
    Input::Request { id: id.to_string(), enabled: false }
}

#[test]
fn enabling_goes_connecting_then_gets_the_link_and_connects() {
    let mut r = None;
    assert!(wants_request(&r, true));
    assert_eq!(step(&mut r, on("host_req_2")).unwrap().state, "connecting");
    // una seconda accensione mentre si collega non manda nulla
    assert!(!wants_request(&r, true));
    // la risposta di un'altra richiesta non conta
    let url = json!({"session_url": "https://claude.ai/code/session_01x"});
    assert!(step(&mut r, Input::Response { id: "host_req_1", ok: true, payload: &url }).is_none());
    let s = step(&mut r, Input::Response { id: "host_req_2", ok: true, payload: &url }).unwrap();
    assert_eq!((s.state.as_str(), s.url.as_deref()), ("connecting", Some("https://claude.ai/code/session_01x")));
    let s = step(&mut r, Input::Bridge("connected")).unwrap();
    assert_eq!((s.state.as_str(), s.url.as_deref()), ("connected", Some("https://claude.ai/code/session_01x")));
    // stesso stato: niente da emettere
    assert!(step(&mut r, Input::Bridge("connected")).is_none());
}

#[test]
fn a_refused_enable_is_off_with_the_reason() {
    let mut r = None;
    step(&mut r, on("host_req_3"));
    let err = json!({"error": "Remote Control requires a claude.ai subscription"});
    let s = step(&mut r, Input::Response { id: "host_req_3", ok: false, payload: &err }).unwrap();
    assert_eq!(s.state, "off");
    assert!(s.error.unwrap().contains("subscription"));
    assert!(r.is_none());
}

#[test]
fn the_cli_saying_connected_wins_even_if_we_thought_it_off() {
    let mut r = None;
    assert!(step(&mut r, Input::Bridge("disconnected")).is_none());
    assert_eq!(step(&mut r, Input::Bridge("connected")).unwrap().state, "connected");
    let mut r2 = None;
    assert_eq!(step(&mut r2, Input::Bridge("ready")).unwrap().state, "connecting");
}

#[test]
fn disabling_waits_for_the_answer_and_a_refusal_restores_the_state() {
    let mut r = None;
    step(&mut r, on("a"));
    step(&mut r, Input::Bridge("connected"));
    assert!(wants_request(&r, false));
    assert_eq!(step(&mut r, off("b")).unwrap().state, "disconnecting");
    assert!(!wants_request(&r, false));
    let err = json!({"error": "nope"});
    let s = step(&mut r, Input::Response { id: "b", ok: false, payload: &err }).unwrap();
    assert_eq!((s.state.as_str(), s.error.as_deref()), ("connected", Some("nope")));
    step(&mut r, off("c"));
    // gli stati della CLI durante lo spegnimento non lo riaccendono
    assert!(step(&mut r, Input::Bridge("connected")).is_none());
    let s = step(&mut r, Input::Response { id: "c", ok: true, payload: &Value::Null }).unwrap();
    assert_eq!((s.state.as_str(), s.error), ("off", None));
    assert!(r.is_none() && !wants_request(&r, false));
}

#[test]
fn the_process_ending_turns_it_off_and_says_so() {
    let mut r = None;
    assert!(step(&mut r, Input::Exit).is_none());
    step(&mut r, on("a"));
    let s = step(&mut r, Input::Exit).unwrap();
    assert_eq!(s.state, "off");
    assert!(s.error.unwrap().contains("chiusa"));
}

#[test]
fn only_claude_ai_https_links_are_kept() {
    for (u, ok) in [("https://claude.ai/code/session_1", true), ("http://claude.ai/code/x", false), ("https://claude.ai.evil.com/x", false), ("https://evil.com/https://claude.ai/", false)] {
        let mut r = None;
        step(&mut r, on("a"));
        let p = json!({"session_url": u});
        let s = step(&mut r, Input::Response { id: "a", ok: true, payload: &p }).unwrap();
        assert_eq!(s.url.is_some(), ok, "{u}");
    }
}
