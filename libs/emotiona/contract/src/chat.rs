//! The chat contract Studio, the service and the subscription worker share. The
//! files in `chat/` hold its schemas, limits, instructions and samples, and
//! `chat/README.md` the rules for changing them.
//!
//! Studio alone judges a reply. The service and the worker pass the model's text
//! on as it came, so an invalid reply reaches the code that asks for a retry.
//!
//! A change that adds a field to a message the worker reads must raise
//! [`CHAT_VERSION`], because every message here refuses unknown fields.

use serde::{Deserialize, Deserializer, Serialize, de::DeserializeOwned};
use serde_json::Value;

pub const CHAT_VERSION: u32 = 1;

/// The instructions both model sources send. The browser can't replace them.
pub const INSTRUCTIONS: &str = include_str!("../chat/instructions.txt");
/// The reply format, in the strict structured output subset providers take.
pub const REPLY_SCHEMA: &str = include_str!("../chat/reply.schema.json");
const RETRY_WORDINGS: &str = include_str!("../chat/retry-reasons.json");

pub const MESSAGE_CHARACTERS: usize = 2000;
pub const REPLY_SUMMARY_CHARACTERS: usize = 600;
pub const EXCHANGES: usize = 10;
pub const REQUEST_BYTES: usize = 64 * 1024;
/// The most a source may answer with.
pub const REPLY_BYTES: usize = 256 * 1024;
/// Why something was refused, with a detail for logs and tests. The detail
/// never repeats what was sent.
#[derive(Debug)]
pub struct Refusal<P> {
    pub problem: P,
    pub detail: String,
}

fn refuse<T, P>(problem: P, detail: impl Into<String>) -> Result<T, Refusal<P>> {
    Err(Refusal {
        problem,
        detail: detail.into(),
    })
}

/// A field that may be null but never missing.
fn present<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: DeserializeOwned,
{
    Option::deserialize(deserializer)
}

/// The version of a message this build reads.
#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(try_from = "u32", into = "u32")]
pub struct Version;

impl TryFrom<u32> for Version {
    type Error = &'static str;

    fn try_from(value: u32) -> Result<Self, Self::Error> {
        (value == CHAT_VERSION)
            .then_some(Self)
            .ok_or("unsupported chat version")
    }
}

impl From<Version> for u32 {
    fn from(_: Version) -> Self {
        CHAT_VERSION
    }
}

macro_rules! names {
    ($(#[$meta:meta])* $name:ident { $($variant:ident),+ $(,)? }) => {
        $(#[$meta])*
        #[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
        #[serde(rename_all = "kebab-case")]
        pub enum $name { $($variant),+ }

        impl $name {
            pub const ALL: [Self; [$(Self::$variant),+].len()] = [$(Self::$variant),+];
        }
    };
}

names!(
    /// Why Studio asks for one more reply to the same message.
    RetryReason {
        NotJson,
        WrongShape,
        Digits,
        OutOfRange,
        UnknownReference,
    }
);

names!(
    /// Every way a message can fail, from the service or from a source.
    ChatError {
        InvalidRequest,
        MessageTooLong,
        TooLarge,
        NotOffered,
        RateLimited,
        AlreadyAnswering,
        ServerBusy,
        TimedOut,
        Restarting,
        ReplyTooLarge,
        Off,
        Busy,
        Slow,
        Failed,
        OutOfQuota,
        TooOld,
        UntestedVersion,
        NotConnected,
        KeyRejected,
        NoCredit,
        DailyLimit,
        NoPrivateProvider,
        FormatUnsupported,
        ModelBusy,
        ModelGone,
        NoFreeModel,
        Outage,
    }
);

names!(
    /// The owner's subscription worker as the service sees it.
    WorkerState {
        Ready,
        Off,
        Busy,
        Slow,
        Failed,
        OutOfQuota,
        TooOld,
        UntestedVersion,
    }
);

names!(OpenRouterState {
    Ready,
    NotConnected
});
names!(RecordedState { Ready });
names!(Source {
    Subscription,
    Openrouter,
    Recorded
});
names!(
    /// The failures a worker can report about itself.
    WorkerFailure {
        Busy,
        Slow,
        Failed,
        OutOfQuota,
        UntestedVersion,
    }
);
names!(
    /// The states a worker can report about itself.
    WorkerHealth {
        Ready,
        Busy,
        Failed,
        OutOfQuota,
        UntestedVersion,
    }
);
names!(RequestedSource {
    Subscription,
    Openrouter
});
names!(Volatility {
    Low,
    Medium,
    High,
    Extreme
});
names!(WinKind {
    Line,
    Ways,
    Scatter,
    Count,
    Cluster,
    Pattern
});
names!(StopSource {
    Strips,
    Independent
});

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub enum Tier {
    Low,
    Medium,
    High,
    Premium,
}

/// A string a person or a game file wrote. It is data, never an instruction.
#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Untrusted {
    pub untrusted: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ChatRequest {
    pub version: Version,
    #[serde(deserialize_with = "present")]
    pub source: Option<RequestedSource>,
    pub message: String,
    pub history: Vec<Exchange>,
    #[serde(deserialize_with = "present")]
    pub game: Option<Game>,
    #[serde(deserialize_with = "present")]
    pub retry: Option<RetryReason>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Exchange {
    pub message: String,
    pub reply: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Game {
    #[serde(deserialize_with = "present")]
    pub name: Option<Untrusted>,
    pub reels: i64,
    pub rows: i64,
    pub wins: Vec<WinKind>,
    pub lines: i64,
    pub symbols: Vec<GameSymbol>,
    pub stops: Stops,
    pub features: Features,
    #[serde(deserialize_with = "present")]
    pub targets: Option<Targets>,
    #[serde(deserialize_with = "present")]
    pub figures: Option<Figures>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct GameSymbol {
    #[serde(rename = "ref")]
    pub reference: String,
    pub name: Untrusted,
    pub tier: Tier,
    pub enabled: bool,
    pub pays: String,
    pub locked: Vec<i64>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Stops {
    pub source: StopSource,
    pub counts: Vec<Vec<i64>>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Features {
    #[serde(deserialize_with = "present")]
    pub free_spins: Option<FreeSpins>,
    #[serde(deserialize_with = "present")]
    pub hold_spin: Option<HoldSpin>,
    pub grid_effects: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reel_shift: Option<ReelShift>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReelShift {
    pub marker_ref: String,
    pub reels: Vec<usize>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FreeSpins {
    pub trigger: i64,
    pub spins: i64,
    pub retrigger: i64,
    pub retrigger_spins: i64,
    pub own_paytable: bool,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HoldSpin {
    pub trigger: i64,
    pub spins: i64,
    pub own_paytable: bool,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Targets {
    pub rtp: String,
    pub hit_rate: String,
    #[serde(deserialize_with = "present")]
    pub volatility: Option<Volatility>,
    pub max_win: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Figures {
    pub rtp: f64,
    pub hit_rate: f64,
    pub volatility: f64,
    pub estimate: bool,
}

/// What the service sends the browser for one message.
#[derive(Debug, Deserialize, Serialize)]
#[serde(
    tag = "status",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ChatResponse {
    Reply {
        version: Version,
        source: Source,
        /// The model's text as it came. Studio checks it, so that an invalid
        /// reply reaches the code that asks for a retry.
        reply: String,
        #[serde(deserialize_with = "present")]
        model: Option<String>,
        /// US dollars, as a decimal.
        #[serde(deserialize_with = "present")]
        cost: Option<String>,
    },
    Error {
        version: Version,
        error: ChatError,
        #[serde(deserialize_with = "present")]
        resets_at: Option<String>,
    },
}

/// Which sources an account has.
#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ChatState {
    pub version: Version,
    pub offered: bool,
    pub sources: Vec<SourceState>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "source", rename_all = "kebab-case", deny_unknown_fields)]
pub enum SourceState {
    Subscription {
        state: WorkerState,
    },
    #[serde(rename = "openrouter")]
    OpenRouter {
        state: OpenRouterState,
    },
    Recorded {
        state: RecordedState,
    },
}

/// What the worker answers the service. The service sends it the
/// [`ChatRequest`] unchanged, with its secret in a header.
#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "status", rename_all = "kebab-case", deny_unknown_fields)]
pub enum WorkerMessage {
    Reply {
        version: Version,
        reply: String,
        #[serde(deserialize_with = "present")]
        model: Option<String>,
    },
    Error {
        version: Version,
        error: WorkerFailure,
    },
    State {
        version: Version,
        state: WorkerHealth,
    },
}

/// The version a worker speaks, read even when the rest can't be. A lower one
/// than [`CHAT_VERSION`] means the worker is too old.
pub fn worker_version(message: &[u8]) -> Option<u32> {
    #[derive(Deserialize)]
    struct Versioned {
        version: u32,
    }
    serde_json::from_slice::<Versioned>(message)
        .ok()
        .map(|message| message.version)
}

/// The words the service or worker adds for a retry. No text from the browser
/// reaches the instructions.
pub fn retry_wording(reason: RetryReason) -> String {
    let wordings: Value = serde_json::from_str(RETRY_WORDINGS).expect("retry wordings are JSON");
    let key = serde_json::to_value(reason).expect("a reason is a string");
    wordings[key.as_str().expect("a reason is a string")]
        .as_str()
        .expect("every reason has a wording")
        .to_owned()
}

fn characters(text: &str) -> usize {
    text.chars().count()
}

/// Whether a message was written as it reads. Serde also takes a list of field
/// values for an object, which Studio's schema check refuses.
fn written_as(read: &impl Serialize, sent: &Value) -> bool {
    fn same(left: &Value, right: &Value) -> bool {
        match (left, right) {
            // A figure such as one may come with or without its point.
            (Value::Number(left), Value::Number(right)) => left.as_f64() == right.as_f64(),
            (Value::Array(left), Value::Array(right)) => {
                left.len() == right.len() && left.iter().zip(right).all(|(l, r)| same(l, r))
            }
            (Value::Object(left), Value::Object(right)) => {
                left.len() == right.len()
                    && left
                        .iter()
                        .all(|(key, l)| right.get(key).is_some_and(|r| same(l, r)))
            }
            _ => left == right,
        }
    }
    serde_json::to_value(read).is_ok_and(|read| same(&read, sent))
}

/// Whether a text says nothing. It counts what either `trim` here or in the
/// browser removes, so both sides agree on an empty message.
fn blank(text: &str) -> bool {
    text.chars().all(|c| c.is_whitespace() || c == '\u{feff}')
}

/// Reads a request body, checking its size, shape and limits.
pub fn read_request(body: &[u8]) -> Result<ChatRequest, Refusal<ChatError>> {
    if body.len() > REQUEST_BYTES {
        return refuse(ChatError::TooLarge, "The request is over the size limit.");
    }
    let Ok(sent) = serde_json::from_slice::<Value>(body) else {
        return refuse(ChatError::InvalidRequest, "The request is not JSON.");
    };
    let request = ChatRequest::deserialize(&sent)
        .ok()
        .filter(|request| written_as(request, &sent));
    let Some(request) = request else {
        return refuse(
            ChatError::InvalidRequest,
            "The request has the wrong shape.",
        );
    };
    if blank(&request.message) {
        return refuse(ChatError::InvalidRequest, "The message is empty.");
    }
    if characters(&request.message) > MESSAGE_CHARACTERS {
        return refuse(ChatError::MessageTooLong, "The message is over the limit.");
    }
    if request.history.len() > EXCHANGES
        || request.history.iter().any(|exchange| {
            characters(&exchange.message) > MESSAGE_CHARACTERS
                || characters(&exchange.reply) > REPLY_SUMMARY_CHARACTERS
        })
    {
        return refuse(ChatError::InvalidRequest, "The history is over its limits.");
    }
    Ok(request)
}
