use crate::{Account, models::*};
use matrix_sdk::{
    RoomMemberships,
    room::{IncludeRelations, RelationsOptions},
    ruma::{
        EventId, UserId,
        events::{
            receipt::{ReceiptThread, ReceiptType},
            relation::RelationType,
        },
        uint,
    },
};
use serde_json::{Value, json};
impl Account {
    pub(crate) async fn read_state(&self, room_id: &str, users: Vec<String>) -> Result<Value> {
        if users.len() > 2000 {
            return Err(CoreError::User("Слишком много участников".into()));
        }
        let room = self.room(room_id)?;
        let members = room
            .members_no_sync(RoomMemberships::JOIN)
            .await
            .map_err(crate::network_error)?;
        let mut ids = users
            .into_iter()
            .filter_map(|id| UserId::parse(id).ok())
            .collect::<std::collections::BTreeSet<_>>();
        ids.extend(members.iter().map(|m| m.user_id().to_owned()));
        ids.insert(room.own_user_id().to_owned());
        let mut times = self
            .receipt_times
            .lock()
            .map_err(|_| CoreError::User("Кеш занят".into()))?
            .clone();
        if let Ok(page) = self.cached_page(room_id).await {
            for e in page.events {
                if let (Some(id), Some(ts)) =
                    (e["event_id"].as_str(), e["origin_server_ts"].as_u64())
                {
                    times.insert(format!("{room_id}|{id}"), ts);
                }
            }
        }
        let mut positions = Vec::new();
        let mut unknown = std::collections::BTreeSet::new();
        for id in ids {
            for (thread, label) in [
                (ReceiptThread::Unthreaded, None),
                (ReceiptThread::Main, Some("main")),
            ] {
                for kind in if id == room.own_user_id() {
                    vec![ReceiptType::Read, ReceiptType::ReadPrivate]
                } else {
                    vec![ReceiptType::Read]
                } {
                    if let Some((event, _)) = room
                        .load_user_receipt(kind, &thread, &id)
                        .await
                        .map_err(crate::network_error)?
                    {
                        let key = format!("{room_id}|{event}");
                        if !times.contains_key(&key) {
                            unknown.insert(event.to_owned());
                        }
                        positions.push(json!({"userId":id,"eventId":event,"thread":label}));
                    }
                }
            }
        }
        let mut tasks = tokio::task::JoinSet::new();
        for id in unknown.into_iter().take(16) {
            let room = room.clone();
            tasks.spawn(async move {
                let value =
                    tokio::time::timeout(std::time::Duration::from_secs(2), room.event(&id, None))
                        .await
                        .ok()?
                        .ok()?;
                let raw: Value = serde_json::from_str(value.raw().json().get()).ok()?;
                Some((id.to_string(), raw["origin_server_ts"].as_u64()?))
            });
        }
        while let Some(result) = tasks.join_next().await {
            if let Ok(Some((id, ts))) = result {
                times.insert(format!("{room_id}|{id}"), ts);
            }
        }
        for position in &mut positions {
            position["eventTs"] = json!(times.get(&format!(
                "{room_id}|{}",
                position["eventId"].as_str().unwrap_or_default()
            )));
        }
        while times.len() > 4096 {
            times.pop_first();
        }
        *self
            .receipt_times
            .lock()
            .map_err(|_| CoreError::User("Кеш занят".into()))? = times;
        let profiles = members
            .iter()
            .map(|m| json!({"userId":m.user_id(),"name":m.name(),"avatarUrl":m.avatar_url()}))
            .collect::<Vec<_>>();
        Ok(json!({"positions":positions,"profiles":profiles}))
    }
    pub(crate) async fn reaction_page(
        &self,
        room_id: &str,
        event_id: &str,
        from: Option<String>,
    ) -> Result<Value> {
        if from.as_ref().is_some_and(|s| s.len() > 4096) {
            return Err(CoreError::User("Некорректная страница".into()));
        }
        let room = self.writable_room(room_id).await?;
        let id = EventId::parse(event_id)
            .map_err(|_| CoreError::User("Некорректный ID сообщения".into()))?;
        let response = room
            .relations(
                id,
                RelationsOptions {
                    from,
                    limit: Some(uint!(100)),
                    include_relations: IncludeRelations::RelationsOfType(RelationType::Annotation),
                    ..Default::default()
                },
            )
            .await
            .map_err(crate::network_error)?;
        let events = response
            .chunk
            .iter()
            .filter_map(|e| serde_json::from_str(e.raw().json().get()).ok())
            .collect();
        let page = self
            .timeline_page(room_id, events, None, Vec::new())
            .await?;
        Ok(json!({"events":page.events,"profiles":page.profiles,"next":response.next_batch_token}))
    }
}
