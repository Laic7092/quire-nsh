use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

static CHAPTER_READS: AtomicU64 = AtomicU64::new(0);
static CHAPTER_READ_NS: AtomicU64 = AtomicU64::new(0);
static MEASURE_PLANS: AtomicU64 = AtomicU64::new(0);
static MEASURE_PLAN_NS: AtomicU64 = AtomicU64::new(0);
static MEASURE_WAITS: AtomicU64 = AtomicU64::new(0);
static MEASURE_WAIT_NS: AtomicU64 = AtomicU64::new(0);
static LAYOUT_APPLIES: AtomicU64 = AtomicU64::new(0);
static LAYOUT_APPLY_NS: AtomicU64 = AtomicU64::new(0);
static RENDER_INDEXES: AtomicU64 = AtomicU64::new(0);
static RENDER_INDEX_NS: AtomicU64 = AtomicU64::new(0);
static RENDER_CALLS: AtomicU64 = AtomicU64::new(0);
static RENDER_NS: AtomicU64 = AtomicU64::new(0);
static RENDER_ELEMENTS: AtomicU64 = AtomicU64::new(0);
static CHUNK_ACTIVATIONS: AtomicU64 = AtomicU64::new(0);

fn elapsed_ns(start: &Instant) -> u64 {
    start.elapsed().as_nanos().min(u64::MAX as u128) as u64
}

pub fn record_chapter_read(start: &Instant) {
    CHAPTER_READS.fetch_add(1, Ordering::Relaxed);
    CHAPTER_READ_NS.fetch_add(elapsed_ns(start), Ordering::Relaxed);
}

pub fn record_measure_plan(start: &Instant) {
    MEASURE_PLANS.fetch_add(1, Ordering::Relaxed);
    MEASURE_PLAN_NS.fetch_add(elapsed_ns(start), Ordering::Relaxed);
}

pub fn record_measure_wait(start: &Instant) {
    MEASURE_WAITS.fetch_add(1, Ordering::Relaxed);
    MEASURE_WAIT_NS.fetch_add(elapsed_ns(start), Ordering::Relaxed);
}

pub fn record_layout_apply(start: &Instant) {
    LAYOUT_APPLIES.fetch_add(1, Ordering::Relaxed);
    LAYOUT_APPLY_NS.fetch_add(elapsed_ns(start), Ordering::Relaxed);
}

pub fn record_render_index(start: &Instant) {
    RENDER_INDEXES.fetch_add(1, Ordering::Relaxed);
    RENDER_INDEX_NS.fetch_add(elapsed_ns(start), Ordering::Relaxed);
}

pub fn record_render(start: &Instant, elements: usize) {
    RENDER_CALLS.fetch_add(1, Ordering::Relaxed);
    RENDER_NS.fetch_add(elapsed_ns(start), Ordering::Relaxed);
    RENDER_ELEMENTS.fetch_add(elements as u64, Ordering::Relaxed);
}

pub fn record_chunk_activation() {
    CHUNK_ACTIVATIONS.fetch_add(1, Ordering::Relaxed);
}

pub fn take_json() -> String {
    let take_ns = |value: &AtomicU64| value.swap(0, Ordering::Relaxed);
    let take = |value: &AtomicU64| value.swap(0, Ordering::Relaxed);
    serde_json::json!({
        "chapterReads": take(&CHAPTER_READS),
        "chapterReadMs": take_ns(&CHAPTER_READ_NS) as f64 / 1_000_000.0,
        "measurePlans": take(&MEASURE_PLANS),
        "measurePlanMs": take_ns(&MEASURE_PLAN_NS) as f64 / 1_000_000.0,
        "measureWaits": take(&MEASURE_WAITS),
        "measureWaitMs": take_ns(&MEASURE_WAIT_NS) as f64 / 1_000_000.0,
        "layoutApplies": take(&LAYOUT_APPLIES),
        "layoutApplyMs": take_ns(&LAYOUT_APPLY_NS) as f64 / 1_000_000.0,
        "renderIndexes": take(&RENDER_INDEXES),
        "renderIndexMs": take_ns(&RENDER_INDEX_NS) as f64 / 1_000_000.0,
        "renderCalls": take(&RENDER_CALLS),
        "renderMs": take_ns(&RENDER_NS) as f64 / 1_000_000.0,
        "renderElements": take(&RENDER_ELEMENTS),
        "chunkActivations": take(&CHUNK_ACTIVATIONS),
    })
    .to_string()
}
