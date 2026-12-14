use crate::{Account, models::*, vault};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};

const MAX_PAGE_BYTES: u64 = 8 * 1024 * 1024;
#[derive(Serialize, Deserialize)]
struct Snapshot {
    encrypted: bool,
    page: TimelinePage,
}

// One small protected read restores the sidebar. Opening a chat still loads
// its separate 50-message snapshot with senders, edits and attachments.
#[derive(Serialize, Deserialize, PartialEq)]
struct Preview {
    ts: i64,
    body: Option<String>,
    encrypted: bool,
}

#[derive(Default)]
pub(crate) struct PreviewIndex {
    entries: BTreeMap<String, Preview>,
    dirty: bool,
}

impl PreviewIndex {
    pub(crate) fn open(store: &std::path::Path) -> Self {
        let path = store.join("private-previews-v1");
        let entries = std::fs::metadata(&path)
            .ok()
            .filter(|m| m.len() <= MAX_PAGE_BYTES)
            .and_then(|_| vault::load(&path).ok().flatten())
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        Self {
            entries,
            dirty: false,
        }
    }

    fn update(&mut self, snapshot: &Snapshot) {
        let page = &snapshot.page;
        let Some(last) = page.events.iter().rev().find(|event| primary(event)) else {
            return;
        };
        let edit = page.events.iter().rev().find(|event| {
            event["type"] == "m.room.message"
                && event["sender"] == last["sender"]
                && event["content"]["m.relates_to"]["rel_type"] == "m.replace"
                && event["content"]["m.relates_to"]["event_id"] == last["event_id"]
                && event["content"]["m.new_content"]["body"].is_string()
                && !event["unsigned"]["redacted_because"].is_object()
        });
        let content = edit
            .map(|event| &event["content"]["m.new_content"])
            .unwrap_or(&last["content"]);
        let text = if last["unsigned"]["redacted_because"].is_object() {
            "Сообщение удалено"
        } else if last["type"] != "m.room.message" {
            "Голосование"
        } else {
            match content["msgtype"].as_str() {
                Some("m.image") => "Фото",
                Some("m.video") => "Видео",
                Some("m.audio") if content.get("org.matrix.msc3245.voice").is_some() => {
                    "Голосовое сообщение"
                }
                _ => content["body"].as_str().unwrap_or("Вложение"),
            }
        };
        let preview = Preview {
            ts: last["origin_server_ts"].as_i64().unwrap_or_default(),
            // A missing decryption key should still allow a background retry
            // after key recovery, unlike an already populated local preview.
            body: (last["type"] != "m.room.encrypted"
                || last["unsigned"]["redacted_because"].is_object())
            .then(|| {
                text.split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
                    .chars()
                    .take(160)
                    .collect()
            }),
            encrypted: snapshot.encrypted,
        };
        if self.entries.get(&page.room_id) != Some(&preview) {
            self.entries.insert(page.room_id.clone(), preview);
            self.dirty = true;
        }
    }

    fn flush(&mut self, store: &std::path::Path) -> Result<()> {
        if self.dirty {
            let bytes = serde_json::to_vec(&self.entries)?;
            if bytes.len() as u64 > MAX_PAGE_BYTES - 4096 {
                return Err(CoreError::User("Кеш списка чатов превышает лимит".into()));
            }
            vault::save(&store.join("private-previews-v1"), &bytes)?;
            self.dirty = false;
        }
        Ok(())
    }
}

fn primary(event: &Value) -> bool {
    matches!(
        event["type"].as_str(),
        Some(
            "m.room.message"
                | "m.room.encrypted"
                | "org.matrix.msc3381.poll.start"
                | "m.poll.start"
        )
    ) && event["content"]["m.relates_to"]["rel_type"] != "m.replace"
}
fn retained(existing: Vec<Value>, incoming: &[Value]) -> Vec<Value> {
    let mut events = BTreeMap::<String, Value>::new();
    for event in existing.into_iter().chain(incoming.iter().cloned()) {
        let Some(id) = event["event_id"].as_str().map(str::to_owned) else {
            continue;
        };
        if events.get(&id).is_some_and(|old| {
            old["unsigned"]["redacted_because"].is_object()
                || old["type"] != "m.room.encrypted" && event["type"] == "m.room.encrypted"
        }) {
            continue;
        }
        events.insert(id, event);
    }
    let redactions = events
        .values()
        .filter(|event| event["type"] == "m.room.redaction")
        .filter_map(|event| {
            event["redacts"]
                .as_str()
                .or_else(|| event["content"]["redacts"].as_str())
                .map(|id| (id.to_owned(), event.clone()))
        })
        .collect::<Vec<_>>();
    for (id, redaction) in redactions {
        if let Some(event) = events.get_mut(&id) {
            event["content"] = json!({});
            event["unsigned"]["redacted_because"] = redaction;
        }
    }
    let mut ordered = events.into_values().collect::<Vec<_>>();
    ordered.sort_by(|a, b| {
        a["origin_server_ts"]
            .as_i64()
            .cmp(&b["origin_server_ts"].as_i64())
            .then_with(|| a["event_id"].as_str().cmp(&b["event_id"].as_str()))
    });
    let ids = ordered
        .iter()
        .rev()
        .filter(|event| primary(event))
        .take(50)
        .filter_map(|event| event["event_id"].as_str())
        .collect::<HashSet<_>>();
    let mut remaining_relations = 1950;
    let mut result = ordered
        .iter()
        .rev()
        .filter(|event| {
            if ids.contains(event["event_id"].as_str().unwrap_or("")) {
                return true;
            }
            let related = event["content"]["m.relates_to"]["event_id"]
                .as_str()
                .is_some_and(|id| ids.contains(id))
                || event["redacts"]
                    .as_str()
                    .or_else(|| event["content"]["redacts"].as_str())
                    .is_some_and(|id| ids.contains(id));
            if related && remaining_relations > 0 {
                remaining_relations -= 1;
                true
            } else {
                false
            }
        })
        .cloned()
        .collect::<Vec<_>>();
    result.reverse();
    result
}

impl Account {
    pub(crate) fn apply_previews(&self, rooms: &mut [RoomSummary]) {
        let mut index = self
            .page_cache_lock
            .lock()
            .expect("history cache mutex poisoned");
        let unlocked = self.e2ee_enabled.load(std::sync::atomic::Ordering::Acquire);
        for room in rooms.iter_mut() {
            if room.membership != "joined" {
                continue;
            }
            let Some(preview) = index.entries.get(&room.id) else {
                continue;
            };
            if (preview.encrypted || room.encryption == "encrypted") && !unlocked {
                continue;
            }
            if room.encryption == "encrypted" || preview.ts >= room.last_ts {
                room.last_ts = preview.ts;
                room.last_body.clone_from(&preview.body);
            }
        }
        // A failed index write must not interrupt sync. The per-room files are
        // authoritative and the next refresh will retry the dirty index.
        let _ = index.flush(&self.store_path);
        rooms.sort_by(|a, b| b.last_ts.cmp(&a.last_ts).then_with(|| a.name.cmp(&b.name)));
    }

    /// The server may acknowledge our send before its sync echo. Persist only
    /// acknowledged sends and let the real event replace this provisional time.
    pub(crate) fn remember_sent(
        &self,
        room: &matrix_sdk::Room,
        id: &matrix_sdk::ruma::EventId,
        content: Value,
    ) {
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        let page = TimelinePage {
            room_id: room.room_id().to_string(),
            events: vec![
                json!({"event_id":id,"sender":self.info.user_id,"type":"m.room.message","origin_server_ts":ts,"content":content}),
            ],
            next: None,
            profiles: vec![],
            can_send: true,
            cache_warning: None,
        };
        // A disk error after a successful send must never cause a duplicate retry.
        let _ = self.write_page(&page, false, true);
    }
    fn page_path(&self, room: &str) -> Result<std::path::PathBuf> {
        let id = matrix_sdk::ruma::RoomId::parse(room)
            .map_err(|_| CoreError::User("Некорректный ID комнаты".into()))?;
        // Fixed length, including rooms whose IDs exceed Windows' filename limit.
        use sha2::{Digest, Sha256};
        let name = format!("{:x}", Sha256::digest(id.as_bytes()));
        Ok(self.store_path.join("private-history").join(name))
    }
    fn read_snapshot(&self, room: &str) -> Result<Option<Snapshot>> {
        let path = self.page_path(room)?;
        if !path.exists() {
            return Ok(None);
        }
        if std::fs::metadata(&path)?.len() > MAX_PAGE_BYTES {
            return Err(CoreError::User("Кеш чата превышает лимит".into()));
        }
        let Some(bytes) = vault::load(&path)? else {
            return Ok(None);
        };
        let value: Snapshot = serde_json::from_slice(&bytes)?;
        if value.page.room_id != room {
            return Err(CoreError::User("Повреждён кеш чата".into()));
        }
        Ok(Some(value))
    }
    pub(crate) fn restore_page(&self, room: &str) -> Result<Option<TimelinePage>> {
        let mut index = self
            .page_cache_lock
            .lock()
            .expect("history cache mutex poisoned");
        let Some(snapshot) = self.read_snapshot(room)? else {
            return Ok(None);
        };
        if snapshot.encrypted && !self.e2ee_enabled.load(std::sync::atomic::Ordering::Acquire) {
            return Ok(None);
        }
        // Backfill the index from existing installations without any network.
        index.update(&snapshot);
        Ok(Some(snapshot.page))
    }
    pub(crate) fn remember_page(&self, page: &TimelinePage, refresh_cursor: bool) -> Result<()> {
        self.write_page(page, refresh_cursor, false)
    }
    fn write_page(&self, page: &TimelinePage, refresh_cursor: bool, sent: bool) -> Result<()> {
        let mut index = self
            .page_cache_lock
            .lock()
            .expect("history cache mutex poisoned");
        let previous = self.read_snapshot(&page.room_id).ok().flatten();
        if sent
            && previous.as_ref().is_some_and(|s| {
                s.page
                    .events
                    .iter()
                    .any(|event| event["event_id"] == page.events[0]["event_id"])
            })
        {
            return Ok(());
        }
        let encrypted = previous.as_ref().is_some_and(|snapshot| snapshot.encrypted)
            || self
                .client
                .get_room(
                    &matrix_sdk::ruma::RoomId::parse(&page.room_id)
                        .map_err(|_| CoreError::User("Некорректный ID комнаты".into()))?,
                )
                .is_some_and(|room| room.encryption_state().is_encrypted());
        if encrypted && !self.e2ee_enabled.load(std::sync::atomic::Ordering::Acquire) {
            return Ok(());
        }
        let mut profiles = previous
            .as_ref()
            .map(|snapshot| snapshot.page.profiles.clone())
            .unwrap_or_default()
            .into_iter()
            .map(|profile| (profile.user_id.clone(), profile))
            .collect::<BTreeMap<_, _>>();
        profiles.extend(
            page.profiles
                .iter()
                .cloned()
                .map(|profile| (profile.user_id.clone(), profile)),
        );
        let next = if refresh_cursor {
            page.next.clone()
        } else {
            previous
                .as_ref()
                .map(|snapshot| snapshot.page.next.clone())
                .unwrap_or_else(|| page.next.clone())
        };
        let events = retained(
            previous
                .map(|snapshot| snapshot.page.events)
                .unwrap_or_default(),
            &page.events,
        );
        let senders = events
            .iter()
            .filter_map(|event| event["sender"].as_str())
            .collect::<HashSet<_>>();
        let snapshot = Snapshot {
            encrypted,
            page: TimelinePage {
                room_id: page.room_id.clone(),
                profiles: profiles
                    .into_values()
                    .filter(|profile| senders.contains(profile.user_id.as_str()))
                    .collect(),
                events,
                next,
                can_send: page.can_send,
                cache_warning: None,
            },
        };
        let bytes = serde_json::to_vec(&snapshot)?;
        if bytes.len() as u64 > MAX_PAGE_BYTES - 4096 {
            return Err(CoreError::User("Кеш чата превышает лимит".into()));
        }
        let path = self.page_path(&page.room_id)?;
        std::fs::create_dir_all(path.parent().expect("history directory"))?;
        vault::save(&path, &bytes)?;
        index.update(&snapshot);
        if sent || refresh_cursor {
            index.flush(&self.store_path)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn retains_fifty_messages_with_edits_reactions_and_redactions() {
        let originals = (0..80).map(|i| json!({"event_id":format!("${i}"),"type":"m.room.message","sender":"@a:t","origin_server_ts":i,"content":{"body":format!("Message {i}")}})).collect::<Vec<_>>();
        let changes = vec![
            json!({"event_id":"$edit","type":"m.room.message","sender":"@a:t","origin_server_ts":90,"content":{"m.relates_to":{"rel_type":"m.replace","event_id":"$79"},"m.new_content":{"body":"edited"}}}),
            json!({"event_id":"$redact","type":"m.room.redaction","sender":"@a:t","origin_server_ts":91,"redacts":"$78","content":{}}),
        ];
        let result = retained(originals, &changes);
        assert_eq!(result.iter().filter(|event| primary(event)).count(), 50);
        assert!(result.iter().any(|event| event["event_id"] == "$edit"));
        let deleted = result
            .iter()
            .find(|event| event["event_id"] == "$78")
            .unwrap();
        assert_eq!(deleted["content"], json!({}));
        assert!(deleted["unsigned"]["redacted_because"].is_object());
        assert!(!result.iter().any(|event| event["event_id"] == "$29"));
    }
}
