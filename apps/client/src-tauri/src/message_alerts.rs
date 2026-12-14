//! Message delivery belongs to the sync worker, including when a hidden
//! WebView has stopped processing JavaScript. Never alert on a /messages page.
use super::{
    Backend,
    notifications::{self, Target},
};
use matrixgram_core::{
    Account,
    models::{RoomSummary, TimelinePage, Update},
};
use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet, VecDeque},
    time::Duration,
};
use tokio::sync::watch;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Context {
    session_key: String,
    enabled: bool,
    preview: bool,
    sound: bool,
    reading: Option<String>,
    muted: HashSet<String>,
    names: HashMap<String, String>,
}

pub(crate) struct Settings {
    key: String,
    sender: watch::Sender<Option<Context>>,
}
pub(crate) struct Alerts {
    receiver: watch::Receiver<Option<Context>>,
    seen: VecDeque<String>,
}
pub(crate) fn channel(key: String) -> (Settings, Alerts) {
    let (sender, receiver) = watch::channel(None);
    (
        Settings { key, sender },
        Alerts {
            receiver,
            seen: VecDeque::new(),
        },
    )
}

#[tauri::command]
pub(crate) async fn notification_context(
    state: tauri::State<'_, Backend>,
    context: Context,
) -> Result<(), String> {
    if let Some(settings) = state.alerts.lock().await.as_ref()
        && context.session_key == settings.key
    {
        settings.sender.send_replace(Some(context));
    }
    Ok(())
}

#[cfg(target_os = "android")]
static RESUMED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_ru_madfrog_matrixgram_MainActivity_nativeForeground(
    _env: jni::JNIEnv,
    _activity: jni::objects::JObject,
    visible: jni::sys::jboolean,
) {
    RESUMED.store(visible != 0, std::sync::atomic::Ordering::Release);
}

fn foreground(app: &tauri::AppHandle) -> bool {
    #[cfg(desktop)]
    {
        use tauri::Manager;
        app.get_webview_window("main").is_some_and(|window| {
            window.is_visible().unwrap_or(false)
                && !window.is_minimized().unwrap_or(true)
                && window.is_focused().unwrap_or(false)
        })
    }
    #[cfg(mobile)]
    {
        let _ = app;
        #[cfg(target_os = "android")]
        return RESUMED.load(std::sync::atomic::Ordering::Acquire);
        #[cfg(not(target_os = "android"))]
        true
    }
}

fn incoming(event: &Value, me: &str) -> bool {
    matches!(
        event["type"].as_str(),
        Some(
            "m.room.message"
                | "m.room.encrypted"
                | "m.sticker"
                | "m.poll.start"
                | "org.matrix.msc3381.poll.start"
        )
    ) && event["sender"].as_str().is_some_and(|sender| sender != me)
        && !event["unsigned"]["redacted_because"].is_object()
        && event["content"]["m.relates_to"]["rel_type"] != "m.replace"
}

fn body(event: &Value, preview: bool) -> &str {
    if !preview || event["type"] == "m.room.encrypted" {
        return "Новое сообщение";
    }
    if matches!(
        event["type"].as_str(),
        Some("m.poll.start" | "org.matrix.msc3381.poll.start")
    ) {
        return "Голосование";
    }
    let text = event["content"]["body"].as_str().unwrap_or("Вложение");
    if text.starts_with("> ")
        && event["content"]["m.relates_to"]["m.in_reply_to"].is_object()
        && let Some((_, reply)) = text.split_once("\n\n")
    {
        return reply;
    }
    text
}

impl Alerts {
    pub(crate) async fn ready(&mut self) {
        let _ = tokio::time::timeout(
            Duration::from_secs(3),
            self.receiver.wait_for(Option::is_some),
        )
        .await;
    }

    fn newest<'a>(&mut self, page: &'a TimelinePage, me: &str) -> Option<&'a Value> {
        let deleted: HashSet<_> = page
            .events
            .iter()
            .filter(|e| e["type"] == "m.room.redaction")
            .filter_map(|e| {
                e["redacts"]
                    .as_str()
                    .or_else(|| e["content"]["redacts"].as_str())
            })
            .collect();
        let mut last = None;
        for event in &page.events {
            let Some(id) = event["event_id"].as_str() else {
                continue;
            };
            if !incoming(event, me) || self.seen.iter().any(|old| old == id) {
                continue;
            }
            if self.seen.len() >= 512 {
                self.seen.pop_front();
            }
            self.seen.push_back(id.to_owned());
            if !deleted.contains(id) {
                last = Some(event);
            }
        }
        last
    }

    pub(crate) async fn deliver(
        &mut self,
        app: &tauri::AppHandle,
        account: &Account,
        update: &Update,
    ) -> Result<(), String> {
        if update.initial_sync || update.timelines.is_empty() {
            return Ok(());
        }
        let mut result = Ok(());
        for page in &update.timelines {
            let Some(event) = self.newest(page, &account.info.user_id) else {
                continue;
            };
            let Some(room) = update.rooms.iter().find(|room| room.id == page.room_id) else {
                continue;
            };
            if update.resuming && room.unread == 0 {
                continue;
            }
            if account.notifications_muted(&room.id).await {
                continue;
            }
            let Some(settings) = self.receiver.borrow().clone() else {
                continue;
            };
            if !settings.should_show(room, foreground(app)) {
                continue;
            }
            let title = room
                .direct_user_id
                .as_ref()
                .and_then(|id| settings.names.get(id))
                .unwrap_or(&room.name);
            let target = Target::Room {
                room_id: room.id.clone(),
                session_key: settings.session_key,
            };
            if let Err(error) = notifications::show(
                app,
                title,
                body(event, settings.preview),
                Some(target),
                settings.sound,
            ) {
                result = Err(error);
            }
        }
        result
    }
}

impl Context {
    fn should_show(&self, room: &RoomSummary, foreground: bool) -> bool {
        self.enabled
            && room.membership == "joined"
            && !self.muted.contains(&room.id)
            && !(foreground && self.reading.as_deref() == Some(&room.id))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn replies_survive_reconnect_and_only_the_visible_conversation_is_quiet() {
        let (_, mut alerts) = channel("test".into());
        let room: RoomSummary =
            serde_json::from_value(json!({"id":"!r:t","name":"Работа","membership":"joined",
            "encryption":"encrypted","unread":1,"members":2,"lastTs":1}))
            .unwrap();
        let mut settings = Context {
            session_key: "test".into(),
            enabled: true,
            preview: false,
            sound: true,
            reading: Some("!other:t".into()),
            muted: HashSet::new(),
            names: HashMap::new(),
        };
        assert!(settings.should_show(&room, true));
        settings.reading = Some(room.id.clone());
        assert!(!settings.should_show(&room, true));
        assert!(settings.should_show(&room, false));
        settings.muted.insert(room.id.clone());
        assert!(!settings.should_show(&room, false));
        let page: TimelinePage = serde_json::from_value(json!({"roomId":room.id,"canSend":true,"next":null,"profiles":[],"events":[
            {"event_id":"$reply","type":"m.room.message","sender":"@b:t","origin_server_ts":123,"content":{"body":"> цитата\n\nОтвет","m.relates_to":{"m.in_reply_to":{"event_id":"$x"}}}},
            {"event_id":"$edit","type":"m.room.message","sender":"@b:t","content":{"m.relates_to":{"rel_type":"m.replace"}}},
            {"event_id":"$mine","type":"m.room.message","sender":"@me:t"},
            {"event_id":"$gone","type":"m.room.message","sender":"@b:t"},
            {"event_id":"$redact","type":"m.room.redaction","content":{"redacts":"$gone"}}
        ]})).unwrap();
        let reply = alerts.newest(&page, "@me:t").unwrap();
        assert_eq!(body(reply, false), "Новое сообщение");
        assert_eq!(body(reply, true), "Ответ");
        assert!(alerts.newest(&page, "@me:t").is_none());
    }
}
