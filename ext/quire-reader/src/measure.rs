//! Batched native text measurement for `quire-layout`.
//!
//! A chapter's flow layout asks for the real platform line boxes of its text
//! blocks. The hidden `Text` views below are laid out by the same CoreText /
//! StaticLayout / Pango engine that draws the final pages; their
//! `on_text_layout` and `on_layout` results are fed back into the final layout
//! pass. This keeps one single authority for line breaking.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet, VecDeque};
use std::rc::Rc;

use nsh_core::prelude::*;
use serde_json::{json, Value};

use crate::render::{build_text_block, PageHandlers};

const BATCH_SIZE: usize = 24;

/// A chapter waiting for its native text measurements.
#[derive(Clone)]
pub struct PendingLayout {
    pub raw: String,
    pub html: String,
    pub options: String,
    pub job_id: u64,
}

#[derive(Clone)]
pub struct MeasureItem {
    pub job_id: u64,
    pub id: String,
    pub request: Value,
    pub rich: bool,
}

#[derive(Default)]
struct Report {
    lines: Option<Vec<Value>>,
    height: Option<f64>,
}

struct Job {
    id: u64,
    rich: bool,
    styles: Rc<Vec<Value>>,
    requests: Vec<Value>,
    next: usize,
    results: HashMap<String, Value>,
}

struct Active {
    job_id: u64,
    seq: u64,
    items: Vec<MeasureItem>,
    expected: HashSet<String>,
    reports: HashMap<String, Report>,
}

#[derive(Default)]
struct Queue {
    next_id: u64,
    next_seq: u64,
    jobs: VecDeque<Job>,
    active: Option<Active>,
    completed: HashMap<u64, String>,
}

impl Queue {
    fn poll(&mut self) -> bool {
        let mut visible_changed = false;
        loop {
            if self.active.is_some() {
                break;
            }
            let ready_job = self
                .jobs
                .front()
                .map(|job| job.next >= job.requests.len())
                .unwrap_or(false);
            if ready_job {
                let Some(job) = self.jobs.pop_front() else {
                    break;
                };
                let mut map = serde_json::Map::new();
                for (id, value) in job.results {
                    map.insert(id, value);
                }
                let output = serde_json::to_string(&Value::Object(map))
                    .unwrap_or_else(|_| "{}".to_string());
                self.completed.insert(job.id, output);
                continue;
            }
            let Some(job) = self.jobs.front_mut() else {
                break;
            };
            let start = job.next;
            let end = (start + BATCH_SIZE).min(job.requests.len());
            if end <= start {
                job.next = job.requests.len();
                continue;
            }
            let items: Vec<MeasureItem> = job.requests[start..end]
                .iter()
                .map(|request| MeasureItem {
                    job_id: job.id,
                    id: request
                        .get("id")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    request: request.clone(),
                    rich: job.rich,
                })
                .collect();
            let expected = items.iter().map(|item| item.id.clone()).collect();
            job.next = end;
            let job_id = job.id;
            self.next_seq += 1;
            let seq = self.next_seq;
            self.active = Some(Active {
                job_id,
                seq,
                items,
                expected,
                reports: HashMap::new(),
            });
            visible_changed = true;
            break;
        }
        visible_changed
    }

    fn finish_active_if_ready(&mut self) -> bool {
        let ready = self
            .active
            .as_ref()
            .map(|active| {
                active.expected.iter().all(|id| {
                    active
                        .reports
                        .get(id)
                        .map(|report| report.lines.is_some() && report.height.is_some())
                        .unwrap_or(false)
                })
            })
            .unwrap_or(false);
        if !ready {
            return false;
        }
        let Some(active) = self.active.take() else {
            return false;
        };
        let mut finished = None;
        if let Some(job) = self.jobs.iter_mut().find(|job| job.id == active.job_id) {
            for (id, report) in active.reports {
                if let (Some(lines), Some(height)) = (report.lines, report.height) {
                    job.results
                        .insert(id, json!({"height": height, "lines": lines}));
                }
            }
            if job.next >= job.requests.len() {
                if let Some(position) = self.jobs.iter().position(|job| job.id == active.job_id) {
                    finished = self.jobs.remove(position);
                }
            }
        }
        if let Some(job) = finished {
            let mut map = serde_json::Map::new();
            for (id, value) in job.results {
                map.insert(id, value);
            }
            let output = serde_json::to_string(&Value::Object(map))
                .unwrap_or_else(|_| "{}".to_string());
            self.completed.insert(job.id, output);
        }
        true
    }

    fn fail_active(&mut self, seq: u64) -> bool {
        if self.active.as_ref().map(|active| active.seq) != Some(seq) {
            return false;
        }
        let Some(active) = self.active.take() else {
            return false;
        };
        let mut finished = None;
        if let Some(job) = self.jobs.iter_mut().find(|job| job.id == active.job_id) {
            for (id, report) in active.reports {
                if let (Some(lines), Some(height)) = (report.lines, report.height) {
                    job.results
                        .insert(id, json!({"height": height, "lines": lines}));
                }
            }
            if job.next >= job.requests.len() {
                if let Some(position) = self.jobs.iter().position(|job| job.id == active.job_id) {
                    finished = self.jobs.remove(position);
                }
            }
        }
        if let Some(job) = finished {
            let mut map = serde_json::Map::new();
            for (id, value) in job.results {
                map.insert(id, value);
            }
            let output = serde_json::to_string(&Value::Object(map))
                .unwrap_or_else(|_| "{}".to_string());
            self.completed.insert(job.id, output);
        }
        true
    }
}

/// Coordinates layout requests from both reading views.
#[derive(Clone)]
pub struct MeasureCoordinator {
    queue: Rc<RefCell<Queue>>,
    /// Bumped whenever the hidden measurement views should change.
    pub render_rev: Signal<u64>,
    /// Bumped whenever one batch finishes, waking the view to lay out again.
    pub tick: Signal<u64>,
}

impl MeasureCoordinator {
    pub fn new() -> Self {
        Self {
            queue: Rc::new(RefCell::new(Queue::default())),
            render_rev: signal(0u64),
            tick: signal(0u64),
        }
    }

    pub fn enqueue(&self, request: Value) -> u64 {
        let rich = request.get("rich").and_then(Value::as_bool).unwrap_or(false);
        let styles = request
            .get("styles")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let requests = request
            .get("requests")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let mut queue = self.queue.borrow_mut();
        let id = queue.next_id;
        queue.next_id += 1;
        if requests.is_empty() {
            queue.completed.insert(id, "{}".to_string());
        } else {
            queue.jobs.push_back(Job {
                id,
                rich,
                styles: Rc::new(styles),
                requests,
                next: 0,
                results: HashMap::new(),
            });
        }
        id
    }

    pub fn take_ready(&self, job_id: u64) -> Option<String> {
        self.queue.borrow_mut().completed.remove(&job_id)
    }

    pub fn cancel_all(&self) {
        {
            let mut queue = self.queue.borrow_mut();
            queue.jobs.clear();
            queue.active = None;
            queue.completed.clear();
        }
        self.render_rev.set(self.render_rev.get_untracked() + 1);
    }

    pub fn poll(&self) {
        let changed = self.queue.borrow_mut().poll();
        if changed {
            self.render_rev.set(self.render_rev.get_untracked() + 1);
            let seq = self.queue.borrow().active.as_ref().map(|active| active.seq);
            if let Some(seq) = seq {
                let coordinator = self.clone();
                set_timeout(std::time::Duration::from_millis(3000), move || {
                    coordinator.timeout(seq);
                });
            }
        }
    }

    fn timeout(&self, seq: u64) {
        let failed = self.queue.borrow_mut().fail_active(seq);
        if failed {
            self.render_rev.set(self.render_rev.get_untracked() + 1);
            self.tick.set(self.tick.get_untracked() + 1);
        }
    }

    fn snapshot_batch(&self) -> Option<(Rc<Vec<Value>>, Vec<MeasureItem>)> {
        let queue = self.queue.borrow();
        let active = queue.active.as_ref()?;
        let job = queue.jobs.iter().find(|job| job.id == active.job_id)?;
        Some((job.styles.clone(), active.items.clone()))
    }

    fn report(
        &self,
        job_id: u64,
        id: &str,
        lines: Option<Vec<Value>>,
        height: Option<f64>,
    ) {
        let completed = {
            let mut queue = self.queue.borrow_mut();
            if let Some(active) = queue.active.as_mut() {
                if active.job_id == job_id && active.expected.contains(id) {
                    let report = active.reports.entry(id.to_string()).or_default();
                    if let Some(lines) = lines {
                        report.lines = Some(lines);
                    }
                    if let Some(height) = height {
                        report.height = Some(height);
                    }
                }
            }
            queue.finish_active_if_ready()
        };
        if completed {
            self.render_rev.set(self.render_rev.get_untracked() + 1);
            self.tick.set(self.tick.get_untracked() + 1);
        }
    }

    fn report_lines(&self, job_id: u64, id: &str, lines: Vec<Value>) {
        self.report(job_id, id, Some(lines), None);
    }

    fn report_height(&self, job_id: u64, id: &str, height: f64) {
        self.report(job_id, id, None, Some(height));
    }

    /// Hidden measurement layer; place it in the reading view's tree.
    pub fn measure_layer(&self) -> AnyElement {
        let coordinator = self.clone();
        dynamic(move || {
            let _ = coordinator.render_rev.get();
            let mut layer = view()
                .absolute()
                .left(px(0.0))
                .top(px(0.0))
                .right(px(0.0))
                .opacity(0.0)
                .pointer_events(PointerEvents::None);
            let Some((styles, items)) = coordinator.snapshot_batch() else {
                return layer.into_element();
            };
            let handlers = PageHandlers::noop();
            for item in items {
                let style_idx = item
                    .request
                    .get("style")
                    .and_then(Value::as_u64)
                    .unwrap_or(0) as usize;
                let Some(style) = styles.get(style_idx) else {
                    continue;
                };
                let width = item
                    .request
                    .get("width")
                    .and_then(Value::as_f64)
                    .unwrap_or(1.0)
                    .max(1.0);
                let plain = item
                    .request
                    .get("plain")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let nodes = if item.rich {
                    item.request
                        .get("nodes")
                        .and_then(Value::as_array)
                        .map(Vec::as_slice)
                } else {
                    None
                };
                let mut el = build_text_block(
                    style,
                    &styles,
                    nodes,
                    plain,
                    width,
                    &handlers,
                    0,
                );
                let lines_coord = coordinator.clone();
                let height_coord = coordinator.clone();
                let job_id = item.job_id;
                let lines_id = item.id.clone();
                let key = item.id.clone();
                let height_id = item.id;
                el = el
                    .on_text_layout(move |geometry| {
                        let lines = geometry
                            .lines()
                            .into_iter()
                            .map(|line| {
                                json!([
                                    line.y.0 as f64,
                                    line.height.0 as f64,
                                    line.start,
                                    line.end,
                                    line.text
                                ])
                            })
                            .collect::<Vec<_>>();
                        lines_coord.report_lines(job_id, &lines_id, lines);
                    })
                    .on_layout(move |bounds: &Bounds<Points>| {
                        height_coord.report_height(
                            job_id,
                            &height_id,
                            bounds.size.height.0 as f64,
                        );
                    });
                layer = layer.child(el.key(key));
            }
            layer.into_element()
        })
    }
}

impl Default for MeasureCoordinator {
    fn default() -> Self {
        Self::new()
    }
}
