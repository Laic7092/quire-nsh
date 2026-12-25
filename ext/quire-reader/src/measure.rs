use std::cell::RefCell;
use std::collections::{HashMap, HashSet, VecDeque};
use std::rc::Rc;

use nsh_core::prelude::*;
use quire_layout::model::{MeasuredBlock, MeasuredLine, MeasureOutput, RequestOut, Style};

use crate::render::{build_text_block, PageHandlers, Palette};

const BATCH_SIZE: usize = 24;

#[derive(Clone)]
pub struct MeasureItem {
    pub job_id: u64,
    pub id: String,
    pub request: RequestOut,
    pub rich: bool,
}

#[derive(Default)]
struct Report {
    lines: Option<Vec<MeasuredLine>>,
    height: Option<f64>,
}

struct Job {
    id: u64,
    rich: bool,
    styles: Rc<Vec<Style>>,
    requests: Vec<RequestOut>,
    next: usize,
    results: HashMap<String, MeasuredBlock>,
}

struct Active {
    job_id: u64,
    seq: u64,
    items: Rc<Vec<MeasureItem>>,
    expected: HashSet<String>,
    reports: HashMap<String, Report>,
}

#[derive(Default)]
struct Queue {
    next_id: u64,
    next_seq: u64,
    jobs: VecDeque<Job>,
    active: Option<Active>,
    completed: HashMap<u64, HashMap<String, MeasuredBlock>>,
}

impl Queue {
    fn complete_job(&mut self, job: Job) {
        self.completed.insert(job.id, job.results);
    }

    fn start_next(&mut self) -> bool {
        if self.active.is_some() {
            return false;
        }
        loop {
            let ready_empty = self
                .jobs
                .front()
                .map(|job| job.next >= job.requests.len())
                .unwrap_or(false);
            if ready_empty {
                if let Some(job) = self.jobs.pop_front() {
                    self.complete_job(job);
                }
                continue;
            }
            let Some(job) = self.jobs.front_mut() else {
                return false;
            };
            let start = job.next;
            let end = (start + BATCH_SIZE).min(job.requests.len());
            if end <= start {
                job.next = job.requests.len();
                continue;
            }
            let rich = job.rich;
            let job_id = job.id;
            let items: Vec<MeasureItem> = job.requests[start..end]
                .iter_mut()
                .map(|slot| {
                    let id = slot.id.clone();
                    MeasureItem {
                        job_id,
                        id,
                        request: std::mem::take(slot),
                        rich,
                    }
                })
                .collect();
            let expected = items.iter().map(|item| item.id.clone()).collect();
            let items = Rc::new(items);
            job.next = end;
            self.next_seq += 1;
            let seq = self.next_seq;
            self.active = Some(Active {
                job_id,
                seq,
                items,
                expected,
                reports: HashMap::new(),
            });
            return true;
        }
    }

    fn finish_active_if_ready(&mut self) -> Option<bool> {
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
            return None;
        }
        let active = self.active.take()?;
        let mut finished_job = None;
        if let Some(job) = self.jobs.iter_mut().find(|job| job.id == active.job_id) {
            for (id, report) in active.reports {
                if let (Some(lines), Some(height)) = (report.lines, report.height) {
                    job.results.insert(id, MeasuredBlock { height, lines });
                }
            }
            if job.next >= job.requests.len() {
                if let Some(position) = self.jobs.iter().position(|job| job.id == active.job_id) {
                    finished_job = self.jobs.remove(position);
                }
            }
        }
        let completed = finished_job.is_some();
        if let Some(job) = finished_job {
            self.complete_job(job);
        }
        Some(completed)
    }

    fn fail_active(&mut self, seq: u64) -> Option<bool> {
        if self.active.as_ref().map(|active| active.seq) != Some(seq) {
            return None;
        }
        let active = self.active.take()?;
        let mut finished_job = None;
        if let Some(job) = self.jobs.iter_mut().find(|job| job.id == active.job_id) {
            for (id, report) in active.reports {
                if let (Some(lines), Some(height)) = (report.lines, report.height) {
                    job.results.insert(id, MeasuredBlock { height, lines });
                }
            }
            if job.next >= job.requests.len() {
                if let Some(position) = self.jobs.iter().position(|job| job.id == active.job_id) {
                    finished_job = self.jobs.remove(position);
                }
            }
        }
        let completed = finished_job.is_some();
        if let Some(job) = finished_job {
            self.complete_job(job);
        }
        Some(completed)
    }
}

#[derive(Clone)]
pub struct MeasureCoordinator {
    queue: Rc<RefCell<Queue>>,
    pub render_rev: Signal<u64>,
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

    pub fn enqueue(&self, output: MeasureOutput) -> u64 {
        let rich = output.rich;
        let styles = output.styles;
        let requests = output.requests;
        let mut queue = self.queue.borrow_mut();
        let id = queue.next_id;
        queue.next_id += 1;
        if requests.is_empty() {
            queue.completed.insert(id, HashMap::new());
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

    pub fn take_ready(&self, job_id: u64) -> Option<HashMap<String, MeasuredBlock>> {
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

    pub fn abandon(&self, job_ids: &[u64]) {
        if job_ids.is_empty() {
            return;
        }
        let changed = {
            let mut queue = self.queue.borrow_mut();
            let before = queue.jobs.len();
            queue.jobs.retain(|job| !job_ids.contains(&job.id));
            let dropped_active = queue
                .active
                .as_ref()
                .map(|active| job_ids.contains(&active.job_id))
                .unwrap_or(false);
            if dropped_active {
                queue.active = None;
            }
            for id in job_ids {
                queue.completed.remove(id);
            }
            dropped_active || queue.jobs.len() != before
        };
        if changed {
            self.render_rev.set(self.render_rev.get_untracked() + 1);
        }
    }

    fn wake_render(&self) {
        self.render_rev.set(self.render_rev.get_untracked() + 1);
    }

    fn schedule_timeout(&self, seq: u64) {
        let coordinator = self.clone();
        set_timeout(std::time::Duration::from_millis(3000), move || {
            coordinator.timeout(seq);
        });
    }

    pub fn poll(&self) {
        let started = self.queue.borrow_mut().start_next();
        if started {
            self.wake_render();
            let seq = self.queue.borrow().active.as_ref().map(|active| active.seq);
            if let Some(seq) = seq {
                self.schedule_timeout(seq);
            }
        }
    }

    fn timeout(&self, seq: u64) {
        let (failed, started) = {
            let mut queue = self.queue.borrow_mut();
            let failed = queue.fail_active(seq);
            let started = if failed.is_some() {
                queue.start_next()
            } else {
                false
            };
            (failed, started)
        };
        if started {
            self.wake_render();
            let seq = self.queue.borrow().active.as_ref().map(|active| active.seq);
            if let Some(seq) = seq {
                self.schedule_timeout(seq);
            }
        } else if failed.is_some() {
            self.wake_render();
        }
        if failed == Some(true) {
            self.tick.set(self.tick.get_untracked() + 1);
        }
    }

    fn snapshot_batch(&self) -> Option<(Rc<Vec<Style>>, Rc<Vec<MeasureItem>>)> {
        let queue = self.queue.borrow();
        let active = queue.active.as_ref()?;
        let job = queue.jobs.iter().find(|job| job.id == active.job_id)?;
        Some((job.styles.clone(), active.items.clone()))
    }

    fn report(
        &self,
        job_id: u64,
        id: &str,
        lines: Option<Vec<MeasuredLine>>,
        height: Option<f64>,
    ) {
        let (finished, started) = {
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
            let finished = queue.finish_active_if_ready();
            let started = if finished.is_some() {
                queue.start_next()
            } else {
                false
            };
            (finished, started)
        };
        if started {
            self.wake_render();
            let seq = self.queue.borrow().active.as_ref().map(|active| active.seq);
            if let Some(seq) = seq {
                self.schedule_timeout(seq);
            }
        } else if finished.is_some() {
            self.wake_render();
        }
        if finished == Some(true) {
            self.tick.set(self.tick.get_untracked() + 1);
        }
    }

    fn report_lines(&self, job_id: u64, id: &str, lines: Vec<MeasuredLine>) {
        self.report(job_id, id, Some(lines), None);
    }

    fn report_height(&self, job_id: u64, id: &str, height: f64) {
        self.report(job_id, id, None, Some(height));
    }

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
            for item in items.iter() {
                let Some(style) = styles.get(item.request.style) else {
                    continue;
                };
                let width = item.request.width.max(1.0);
                let plain = item.request.plain.as_str();
                let nodes = if item.rich {
                    Some(item.request.nodes.as_slice())
                } else {
                    None
                };
                let palette = Palette::light();
                let mut el = build_text_block(
                    style,
                    styles.as_slice(),
                    nodes,
                    plain,
                    width,
                    &handlers,
                    0,
                    &palette,
                    &[],
                    None,
                );
                let lines_coord = coordinator.clone();
                let height_coord = coordinator.clone();
                let job_id = item.job_id;
                let lines_id = item.id.clone();
                let key = format!("{}-{}", job_id, item.id);
                let height_id = item.id.clone();
                el = el
                    .on_text_layout(move |geometry| {
                        let lines = geometry
                            .lines()
                            .into_iter()
                            .map(|line| MeasuredLine {
                                y: line.y.0 as f64,
                                height: line.height.0 as f64,
                                start: line.start as usize,
                                end: line.end as usize,
                                text: line.text,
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
