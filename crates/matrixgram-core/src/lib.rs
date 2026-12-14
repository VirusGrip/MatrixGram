pub mod cache;
mod features;
pub mod file_transfer;
#[cfg(test)]
mod integration_tests;
mod local_history;
mod message_activity;
pub mod models;
pub mod operations;
pub mod policy;
mod polls;
mod vault;
#[cfg(target_os = "android")]
pub use vault::{
    android_create_download, android_media_permissions, android_notification_permissions,
    android_open_shared_file, android_release_shared_file, android_save_file,
    initialize_android_vault,
};

use cache::Cache;
use matrix_sdk::{
    Client, Room, RoomState,
    authentication::matrix::MatrixSession,
    config::SyncSettings,
    encryption::{BackupDownloadStrategy, EncryptionSettings},
    room::MessagesOptions,
    ruma::{
        OwnedEventId, OwnedRoomId, RoomId, TransactionId,
        api::client::{
            receipt::create_receipt::v3::ReceiptType, room::create_room,
            state::get_state_event_for_key, voip::get_turn_server_info,
        },
        events::StateEventType,
        uint,
    },
};
use models::*;
use policy::*;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

#[derive(Serialize, Deserialize)]
struct SavedSession {
    homeserver: String,
    store_id: String,
    session: MatrixSession,
    #[serde(default)]
    store_passphrase: Option<String>,
}

pub struct Account {
    pub client: Client,
    pub cache: Cache,
    pub info: SessionInfo,
    data_dir: PathBuf,
    sync_lock: tokio::sync::Mutex<()>,
    e2ee_enabled: AtomicBool,
    direct_lock: tokio::sync::Mutex<()>,
    draft_lock: std::sync::Mutex<()>,
    page_cache_lock: std::sync::Mutex<local_history::PreviewIndex>,
    rooms_lock: tokio::sync::Mutex<()>,
    receipt_times: std::sync::Mutex<std::collections::BTreeMap<String, u64>>,
    has_synced: AtomicBool,
    store_path: PathBuf,
}

/// Initialize HTTPS clients that can start before a Matrix account is opened.
pub fn install_tls() {
    let _ = rustls::crypto::ring::default_provider().install_default();
}
pub(crate) fn mentioned_users(
    body: &str,
) -> std::collections::BTreeSet<matrix_sdk::ruma::OwnedUserId> {
    body.split_whitespace()
        .filter_map(|word| {
            let word = word.trim_matches(|c: char| {
                matches!(c, ',' | '.' | '!' | '?' | '(' | ')' | '"' | '\'' | ';')
            });
            matrix_sdk::ruma::UserId::parse(word).ok()
        })
        .collect()
}

async fn build_client(homeserver: &str, store_path: &Path, passphrase: &str) -> Result<Client> {
    install_tls();
    let client = Client::builder()
        .homeserver_url(homeserver)
        .sqlite_store(store_path.join("sdk-e2ee-v1"), Some(passphrase))
        .with_encryption_settings(EncryptionSettings {
            auto_enable_cross_signing: false,
            auto_enable_backups: false,
            backup_download_strategy: BackupDownloadStrategy::Manual,
        })
        .user_agent(concat!("MatrixGram/", env!("CARGO_PKG_VERSION")))
        .respect_login_well_known(false)
        .build()
        .await
        .map_err(network_error)?;
    client
        .media()
        .set_media_retention_policy(
            matrix_sdk::media::MediaRetentionPolicy::new()
                .with_max_cache_size(Some(256 * 1024 * 1024))
                .with_max_file_size(Some(26 * 1024 * 1024)),
        )
        .await
        .map_err(network_error)?;
    Ok(client)
}

impl Account {
    pub async fn login(
        data_dir: &Path,
        homeserver: &str,
        username: &str,
        password: &str,
    ) -> Result<Self> {
        let server = validate_homeserver(homeserver)?.to_string();
        if username.trim().is_empty() || password.is_empty() {
            return Err(CoreError::User("Введите логин и пароль".into()));
        }
        std::fs::create_dir_all(data_dir)?;
        let store_id = uuid::Uuid::new_v4().to_string();
        let store_path = data_dir.join("accounts").join(&store_id);
        let passphrase = format!("{}{}", uuid::Uuid::new_v4(), uuid::Uuid::new_v4());
        let client = build_client(&server, &store_path, &passphrase).await?;
        client.matrix_auth().login_username(username.trim(), password)
            .initial_device_display_name("MatrixGram")
            .send().await.map_err(|_| CoreError::User("Не удалось войти. Проверьте логин и пароль. Сервер должен поддерживать вход по паролю; SSO и дополнительные этапы пока не поддерживаются.".into()))?;
        let session = client
            .matrix_auth()
            .session()
            .ok_or_else(|| CoreError::User("Сервер не вернул сессию".into()))?;
        let saved = SavedSession {
            homeserver: server.clone(),
            store_id,
            session,
            store_passphrase: Some(passphrase),
        };
        let persisted = match vault::save(
            &data_dir.join("session.dpapi"),
            &serde_json::to_vec(&saved)?,
        ) {
            Ok(value) => value,
            Err(error) => {
                let _ = client.matrix_auth().logout().await;
                return Err(error);
            }
        };
        Self::from_client(client, data_dir, store_path, server, persisted)
    }

    pub async fn restore(data_dir: &Path) -> Result<Option<Self>> {
        let Some(bytes) = vault::load(&data_dir.join("session.dpapi"))? else {
            return Ok(None);
        };
        let mut saved: SavedSession = serde_json::from_slice(&bytes)?;
        validate_homeserver(&saved.homeserver)?;
        uuid::Uuid::parse_str(&saved.store_id)
            .map_err(|_| CoreError::User("Повреждён путь сессии".into()))?;
        let store_path = data_dir.join("accounts").join(&saved.store_id);
        // 0.1.0 had no crypto store. Keep its account folder and drafts, while
        // recreating SDK state in a separate encrypted store for the SAME device.
        if saved.store_passphrase.is_none() {
            saved.store_passphrase =
                Some(format!("{}{}", uuid::Uuid::new_v4(), uuid::Uuid::new_v4()));
            vault::save(
                &data_dir.join("session.dpapi"),
                &serde_json::to_vec(&saved)?,
            )?;
        }
        let client = build_client(
            &saved.homeserver,
            &store_path,
            saved
                .store_passphrase
                .as_deref()
                .expect("store key generated"),
        )
        .await?;
        client
            .matrix_auth()
            .restore_session(saved.session, Default::default())
            .await
            .map_err(network_error)?;
        Ok(Some(Self::from_client(
            client,
            data_dir,
            store_path,
            saved.homeserver,
            true,
        )?))
    }

    fn from_client(
        client: Client,
        data_dir: &Path,
        store_path: PathBuf,
        server: String,
        persisted: bool,
    ) -> Result<Self> {
        let info = SessionInfo {
            user_id: client
                .user_id()
                .map(ToString::to_string)
                .unwrap_or_default(),
            device_id: client
                .device_id()
                .map(ToString::to_string)
                .unwrap_or_default(),
            homeserver: server,
            persisted,
        };
        let cache = Cache::open(&store_path.join("timeline.sqlite3"))?;
        let e2ee_enabled = AtomicBool::new(cache.setting::<bool>("e2ee_enabled")?);
        Ok(Self {
            client,
            info,
            cache,
            data_dir: data_dir.to_owned(),
            sync_lock: tokio::sync::Mutex::new(()),
            e2ee_enabled,
            direct_lock: tokio::sync::Mutex::new(()),
            draft_lock: std::sync::Mutex::new(()),
            page_cache_lock: std::sync::Mutex::new(local_history::PreviewIndex::open(&store_path)),
            rooms_lock: tokio::sync::Mutex::new(()),
            receipt_times: std::sync::Mutex::new(std::collections::BTreeMap::new()),
            has_synced: AtomicBool::new(false),
            store_path,
        })
    }

    pub fn room(&self, room_id: &str) -> Result<Room> {
        let id = RoomId::parse(room_id)
            .map_err(|_| CoreError::User("Некорректный ID комнаты".into()))?;
        self.client
            .get_room(&id)
            .ok_or_else(|| CoreError::User("Комната ещё не синхронизирована".into()))
    }

    // Fetch current encryption state from the server on EVERY content write. A stale
    // cache or a disabled SDK crypto feature must never cause plaintext in E2EE rooms.
    pub async fn writable_room(&self, room_id: &str) -> Result<Room> {
        let room = self.room(room_id)?;
        if room.state() != RoomState::Joined {
            return Err(CoreError::User("Сначала вступите в комнату".into()));
        }
        if room.encryption_state().is_encrypted() && !self.e2ee_enabled.load(Ordering::Acquire) {
            allow_plaintext("encrypted")?;
        }
        let request = get_state_event_for_key::v3::Request::new(
            room.room_id().to_owned(),
            StateEventType::RoomEncryption,
            String::new(),
        );
        match self.client.send(request).await {
            Ok(_) => {
                if !self.e2ee_enabled.load(Ordering::Acquire) {
                    allow_plaintext("encrypted")?;
                }
                // Refresh SDK state before its send path selects encryption.
                room.request_encryption_state()
                    .await
                    .map_err(network_error)?;
                if !room.encryption_state().is_encrypted() {
                    return Err(CoreError::User(
                        "Состояние шифрования изменилось. Дождитесь синхронизации комнаты.".into(),
                    ));
                }
            }
            Err(error)
                if error.client_api_error_kind()
                    == Some(&matrix_sdk::ruma::api::error::ErrorKind::NotFound) => {}
            Err(_) => allow_plaintext("unknown")?,
        }
        Ok(room)
    }

    pub async fn rooms(&self) -> Result<Vec<RoomSummary>> {
        let _guard = self.rooms_lock.lock().await;
        if !self.has_synced.load(Ordering::Acquire) {
            let mut cached = self.cache.rooms()?;
            if !cached.is_empty() {
                self.apply_previews(&mut cached);
                return Ok(cached);
            }
        }
        let mut result = Vec::new();
        for room in self.client.rooms() {
            if room.state() == RoomState::Left || room.state() == RoomState::Banned {
                continue;
            }
            let encryption = match room.encryption_state() {
                matrix_sdk::EncryptionState::Encrypted => "encrypted",
                matrix_sdk::EncryptionState::NotEncrypted => "unencrypted",
                _ => "unknown",
            };
            let (last_body, last_ts) = if encryption == "encrypted" {
                // Private previews are overlaid only after writing the public room table.
                (
                    None,
                    room.latest_event_timestamp()
                        .map(|ts| u64::from(ts.get()) as i64)
                        .unwrap_or(0),
                )
            } else {
                self.cache.last_message(room.room_id().as_str())?
            };
            // m.direct identifies a DM; a two-person group remains a group.
            let direct_user = if room.active_members_count() <= 2 {
                let mut targets = room
                    .direct_targets()
                    .iter()
                    .filter_map(|id| matrix_sdk::ruma::OwnedUserId::try_from(id).ok())
                    .filter(|id| id.as_str() != self.info.user_id)
                    .collect::<Vec<_>>();
                if targets.len() == 1 {
                    targets.pop()
                } else {
                    None
                }
            } else {
                None
            };
            let avatar_url = if let Some(id) = &direct_user {
                room.get_member_no_sync(id)
                    .await
                    .ok()
                    .flatten()
                    .and_then(|member| member.avatar_url().map(ToString::to_string))
            } else {
                room.avatar_url().map(|url| url.to_string())
            };
            result.push(RoomSummary {
                id: room.room_id().to_string(),
                name: room
                    .display_name()
                    .await
                    .map(|name| name.to_string())
                    .unwrap_or_else(|_| room.room_id().to_string()),
                topic: room.topic(),
                membership: if room.state() == RoomState::Invited {
                    "invited"
                } else {
                    "joined"
                }
                .into(),
                encryption: encryption.into(),
                unread: room.unread_notification_counts().notification_count,
                members: room.joined_members_count(),
                last_body,
                last_ts,
                avatar_url,
                direct_user_id: direct_user.map(|id| id.to_string()),
                inviter: if room.state() == RoomState::Invited {
                    room.invite_details()
                        .await
                        .ok()
                        .map(|invite| SenderProfile {
                            user_id: invite.inviter_id.to_string(),
                            name: invite
                                .inviter
                                .as_ref()
                                .map(|m| m.name().to_owned())
                                .unwrap_or_else(|| invite.inviter_id.localpart().to_owned()),
                            avatar_url: invite
                                .inviter
                                .and_then(|m| m.avatar_url().map(ToString::to_string)),
                        })
                } else {
                    None
                },
            });
        }
        self.cache.save_rooms(&result)?;
        self.apply_previews(&mut result);
        Ok(result)
    }

    pub async fn notifications_muted(&self, room_id: &str) -> bool {
        let Ok(id) = RoomId::parse(room_id) else {
            return true;
        };
        matches!(
            self.client
                .notification_settings()
                .await
                .get_user_defined_room_notification_mode(&id)
                .await,
            Some(matrix_sdk::notification_settings::RoomNotificationMode::Mute)
        )
    }

    pub async fn sync_once(&self) -> Result<Update> {
        let _guard = self.sync_lock.lock().await;
        let first = !self.has_synced.load(Ordering::Acquire);
        let resuming = first
            && self
                .client
                .state_store()
                .get_kv_data(matrix_sdk::store::StateStoreDataKey::SyncToken)
                .await
                .ok()
                .flatten()
                .is_some();
        let response = self
            .client
            .sync_once(SyncSettings::default().timeout(if first {
                Duration::ZERO
            } else {
                Duration::from_secs(25)
            }))
            .await
            .map_err(|error| {
                use matrix_sdk::ruma::api::error::ErrorKind;
                if matches!(
                    error.client_api_error_kind(),
                    Some(ErrorKind::UnknownToken(_) | ErrorKind::MissingToken)
                ) {
                    CoreError::User(
                        "Сессия отозвана или истекла. Выйдите через настройки и войдите заново."
                            .into(),
                    )
                } else {
                    network_error(error)
                }
            })?;
        let mut timelines = Vec::new();
        let mut ephemeral = Vec::new();
        for (id, room) in response.rooms.joined {
            for event in &room.ephemeral {
                if let Ok(mut value) = serde_json::from_str::<Value>(event.json().get()) {
                    value["roomId"] = json!(id);
                    ephemeral.push(value);
                }
            }
            let encrypted = self
                .client
                .get_room(&id)
                .is_some_and(|r| r.encryption_state().is_encrypted())
                || room.timeline.events.iter().any(|event| {
                    event.encryption_info().is_some()
                        || event
                            .raw()
                            .get_field::<String>("type")
                            .ok()
                            .flatten()
                            .as_deref()
                            == Some("m.room.encrypted")
                });
            if encrypted && !self.e2ee_enabled.load(Ordering::Acquire) {
                continue;
            }
            let mut events: Vec<Value> = room
                .timeline
                .events
                .iter()
                .filter_map(|event| serde_json::from_str(event.raw().json().get()).ok())
                .collect();
            // The unprotected SQLite event table is for unencrypted rooms only.
            if !encrypted {
                self.cache.save_events(id.as_str(), &events)?;
            }
            // A state-only sync can rename a sender or change channel permissions.
            let state_events = match &room.state {
                matrix_sdk::sync::State::Before(events)
                | matrix_sdk::sync::State::After(events) => events,
            };
            events.extend(
                state_events
                    .iter()
                    .filter_map(|event| serde_json::from_str::<Value>(event.json().get()).ok())
                    .filter(|event| event["type"] == "m.room.pinned_events"),
            );
            let changed_members = state_events
                .iter()
                .filter_map(|event| {
                    let value: Value = serde_json::from_str(event.json().get()).ok()?;
                    (value["type"] == "m.room.member")
                        .then(|| value["state_key"].as_str().map(str::to_owned))
                        .flatten()
                })
                .collect::<Vec<_>>();
            if !events.is_empty() || !state_events.is_empty() {
                let mut page = self
                    .timeline_page(
                        id.as_str(),
                        events,
                        room.timeline.prev_batch,
                        changed_members,
                    )
                    .await?;
                page.cache_warning = self
                    .remember_page(&page, false)
                    .err()
                    .map(|error| error.to_string());
                timelines.push(page);
            }
        }
        self.has_synced.store(true, Ordering::Release);
        Ok(Update {
            initial_sync: first && !resuming,
            resuming,
            rooms: self.rooms().await?,
            timelines,
            connection: "online".into(),
            error: None,
            ephemeral,
        })
    }

    pub async fn history(&self, room_id: &str, from: Option<String>) -> Result<TimelinePage> {
        let room = self.room(room_id)?;
        let encrypted = room
            .latest_encryption_state()
            .await
            .map_err(network_error)?
            .is_encrypted();
        if encrypted && !self.e2ee_enabled.load(Ordering::Acquire) {
            allow_plaintext("encrypted")?;
        }
        let options = || {
            let mut options = MessagesOptions::backward();
            options.from = from.clone();
            options.limit = uint!(50);
            options.filter.lazy_load_options =
                matrix_sdk::ruma::api::client::filter::LazyLoadOptions::Enabled {
                    include_redundant_members: true,
                };
            options
        };
        let mut response = room.messages(options()).await.map_err(network_error)?;
        // Use local crypto keys first. Downloading the whole room backup before
        // every history page made even fully decrypted chats wait for the network.
        let missing_keys = response.chunk.iter().any(|event| {
            event
                .raw()
                .get_field::<String>("type")
                .ok()
                .flatten()
                .as_deref()
                == Some("m.room.encrypted")
        });
        if encrypted
            && missing_keys
            && self.client.encryption().backups().are_enabled().await
            && matches!(
                tokio::time::timeout(
                    Duration::from_secs(10),
                    self.client
                        .encryption()
                        .backups()
                        .download_room_keys_for_room(room.room_id())
                )
                .await,
                Ok(Ok(()))
            )
        {
            response = room.messages(options()).await.map_err(network_error)?;
        }
        let encrypted = encrypted
            || response.chunk.iter().any(|event| {
                event.encryption_info().is_some()
                    || event
                        .raw()
                        .get_field::<String>("type")
                        .ok()
                        .flatten()
                        .as_deref()
                        == Some("m.room.encrypted")
            });
        if encrypted && !self.e2ee_enabled.load(Ordering::Acquire) {
            allow_plaintext("encrypted")?;
        }
        let mut events = response
            .chunk
            .iter()
            .filter_map(|event| serde_json::from_str(event.raw().json().get()).ok())
            .collect::<Vec<Value>>();
        events.reverse();
        if !encrypted {
            self.cache.save_events(room_id, &events)?;
        }
        let mut page = self
            .timeline_page(room_id, events, response.end, Vec::new())
            .await?;
        // /messages returns membership state separately; this low-level SDK API
        // does not store it. Use it for senders absent from the local state store.
        let mut known = page
            .profiles
            .iter()
            .map(|profile| profile.user_id.clone())
            .collect::<std::collections::HashSet<_>>();
        for event in response.state {
            let Ok(value) = serde_json::from_str::<Value>(event.json().get()) else {
                continue;
            };
            if value["type"] != "m.room.member" {
                continue;
            }
            let Some(user) = value["state_key"].as_str() else {
                continue;
            };
            let Ok(id) = matrix_sdk::ruma::UserId::parse(user) else {
                continue;
            };
            if known.insert(user.to_owned()) {
                page.profiles.push(SenderProfile {
                    user_id: user.into(),
                    name: value["content"]["displayname"]
                        .as_str()
                        .filter(|name| !name.is_empty())
                        .unwrap_or(id.localpart())
                        .into(),
                    avatar_url: value["content"]["avatar_url"].as_str().map(str::to_owned),
                });
            }
        }
        page.cache_warning = self
            .remember_page(&page, from.is_none())
            .err()
            .map(|error| error.to_string());
        Ok(page)
    }

    // Profiles and permissions come from the SDK's local state store. They cross
    // IPC with the events, so the first rendered frame has the known display names.
    async fn timeline_page(
        &self,
        room_id: &str,
        events: Vec<Value>,
        next: Option<String>,
        additional_users: Vec<String>,
    ) -> Result<TimelinePage> {
        let room = self.room(room_id)?;
        let users = events
            .iter()
            .filter_map(|event| {
                if event["type"] == "m.room.member" {
                    event["state_key"].as_str()
                } else {
                    event["sender"].as_str()
                }
            })
            .map(str::to_owned)
            .chain(additional_users)
            .collect::<std::collections::BTreeSet<_>>();
        let mut profiles = Vec::new();
        for user in users {
            if let Ok(id) = matrix_sdk::ruma::UserId::parse(user)
                && let Some(member) = room.get_member_no_sync(&id).await.map_err(network_error)?
            {
                profiles.push(SenderProfile {
                    user_id: id.to_string(),
                    name: member.name().to_owned(),
                    avatar_url: member.avatar_url().map(ToString::to_string),
                });
            }
        }
        let power = room.power_levels_or_default().await;
        Ok(TimelinePage {
            room_id: room_id.into(),
            events,
            next,
            profiles,
            cache_warning: None,
            can_send: power.user_can_send_message(
                room.own_user_id(),
                matrix_sdk::ruma::events::MessageLikeEventType::RoomMessage,
            ),
        })
    }

    pub async fn cached_page(&self, room_id: &str) -> Result<TimelinePage> {
        if let Some(page) = self.restore_page(room_id)? {
            return Ok(page);
        }
        self.timeline_page(room_id, self.cached_timeline(room_id)?, None, Vec::new())
            .await
    }

    pub fn cached_timeline(&self, room_id: &str) -> Result<Vec<Value>> {
        if self.room(room_id)?.encryption_state().is_encrypted() {
            return Ok(vec![]);
        }
        self.cache.events(room_id)
    }

    pub async fn send_text(
        &self,
        room_id: &str,
        body: &str,
        txn: &str,
        reply_to: Option<String>,
    ) -> Result<String> {
        validate_body(body)?;
        if txn.is_empty() || txn.len() > 128 {
            return Err(CoreError::User("Некорректный ID отправки".into()));
        }
        let room = self.writable_room(room_id).await?;
        let mut content = if let Some(reply) = reply_to {
            let id = OwnedEventId::try_from(reply)
                .map_err(|_| CoreError::User("Некорректный ID сообщения".into()))?;
            json!({"msgtype":"m.text","body":body,"m.relates_to":{"m.in_reply_to":{"event_id":id}}})
        } else {
            json!({"msgtype":"m.text","body":body})
        };
        content["m.mentions"] = json!({"user_ids":mentioned_users(body)});
        let transaction: &TransactionId = txn.into();
        let response = room
            .send_raw("m.room.message", content.clone())
            .with_transaction_id(transaction)
            .await
            .map_err(network_error)?;
        self.remember_sent(&room, &response.response.event_id, content);
        Ok(response.response.event_id.to_string())
    }

    pub async fn edit(&self, room_id: &str, event_id: &str, body: &str) -> Result<()> {
        validate_body(body)?;
        let room = self.writable_room(room_id).await?;
        let id = OwnedEventId::try_from(event_id.to_owned())
            .map_err(|_| CoreError::User("Некорректный ID сообщения".into()))?;
        let original = room.event(&id, None).await.map_err(network_error)?;
        let raw: Value = serde_json::from_str(original.raw().json().get())?;
        if raw["sender"].as_str() != Some(self.info.user_id.as_str()) {
            return Err(CoreError::User(
                "Редактировать можно только свои сообщения".into(),
            ));
        }
        let users = mentioned_users(body);
        let previous = mentioned_users(raw["content"]["body"].as_str().unwrap_or(""));
        let new_users = users.difference(&previous).cloned().collect::<Vec<_>>();
        room.send_raw("m.room.message", json!({"msgtype":"m.text","body":format!("* {body}"),"m.mentions":{"user_ids":new_users},"m.new_content":{"msgtype":"m.text","body":body,"m.mentions":{"user_ids":users}},"m.relates_to":{"rel_type":"m.replace","event_id":id}})).await.map_err(network_error)?;
        Ok(())
    }

    pub async fn react(&self, room_id: &str, event_id: &str, key: &str) -> Result<()> {
        if key.is_empty() || key.len() > 64 {
            return Err(CoreError::User("Некорректная реакция".into()));
        }
        let room = self.writable_room(room_id).await?;
        let id = OwnedEventId::try_from(event_id.to_owned())
            .map_err(|_| CoreError::User("Некорректный ID сообщения".into()))?;
        room.send_raw(
            "m.reaction",
            json!({"m.relates_to":{"rel_type":"m.annotation","event_id":id,"key":key}}),
        )
        .await
        .map_err(network_error)?;
        Ok(())
    }

    pub async fn redact(&self, room_id: &str, event_id: &str) -> Result<()> {
        let room = self.writable_room(room_id).await?;
        let id = OwnedEventId::try_from(event_id.to_owned())
            .map_err(|_| CoreError::User("Некорректный ID сообщения".into()))?;
        room.redact(&id, None, None).await.map_err(network_error)?;
        Ok(())
    }

    pub async fn create_room(
        &self,
        name: &str,
        invite: Vec<String>,
        public: bool,
    ) -> Result<String> {
        if name.trim().is_empty() || name.len() > 255 {
            return Err(CoreError::User("Введите название до 255 байт".into()));
        }
        let mut request = create_room::v3::Request::new();
        request.name = Some(name.trim().into());
        request.invite = invite
            .into_iter()
            .filter(|s| !s.trim().is_empty())
            .map(|s| {
                matrix_sdk::ruma::UserId::parse(s.trim()).map_err(|_| {
                    CoreError::User("Участник должен быть указан полным Matrix ID".into())
                })
            })
            .collect::<Result<Vec<_>>>()?;
        request.visibility = if public {
            matrix_sdk::ruma::api::client::room::Visibility::Public
        } else {
            matrix_sdk::ruma::api::client::room::Visibility::Private
        };
        request.preset = Some(if public {
            create_room::v3::RoomPreset::PublicChat
        } else {
            create_room::v3::RoomPreset::PrivateChat
        });
        // No m.room.encryption initial state: rooms are deliberately unencrypted.
        let room = self
            .client
            .create_room(request)
            .await
            .map_err(network_error)?;
        Ok(room.room_id().to_string())
    }

    pub async fn join(&self, room_id: &str) -> Result<()> {
        let id = OwnedRoomId::try_from(room_id.to_owned())
            .map_err(|_| CoreError::User("Некорректный ID комнаты".into()))?;
        self.client
            .join_room_by_id(&id)
            .await
            .map_err(network_error)?;
        Ok(())
    }

    pub async fn read(&self, room_id: &str, event_id: &str) -> Result<()> {
        let room = self.room(room_id)?;
        let id = OwnedEventId::try_from(event_id.to_owned())
            .map_err(|_| CoreError::User("Некорректный ID сообщения".into()))?;
        room.send_single_receipt(
            ReceiptType::Read,
            matrix_sdk::ruma::events::receipt::ReceiptThread::Unthreaded,
            id,
        )
        .await
        .map_err(network_error)?;
        Ok(())
    }

    pub async fn turn_servers(&self) -> Result<Value> {
        let response = self
            .client
            .send(get_turn_server_info::v3::Request::new())
            .await
            .map_err(network_error)?;
        // Short-lived credentials only; no server configuration or installation.
        Ok(
            json!({"urls":response.uris,"username":response.username,"credential":response.password,"ttl":response.ttl.as_secs()}),
        )
    }

    pub async fn logout(&self) -> Result<()> {
        if let Err(error) = self.client.matrix_auth().logout().await {
            use matrix_sdk::ruma::api::error::ErrorKind;
            if !matches!(
                error.client_api_error_kind(),
                Some(ErrorKind::UnknownToken(_) | ErrorKind::MissingToken)
            ) {
                return Err(network_error(error));
            }
        }
        vault::clear(&self.data_dir.join("session.dpapi"))?;
        Ok(())
    }

    pub fn forget_local(data_dir: &Path) -> Result<()> {
        vault::clear(&data_dir.join("session.dpapi"))
    }
}

#[cfg(target_os = "android")]
pub use vault::{android_install_update, android_update_path};
