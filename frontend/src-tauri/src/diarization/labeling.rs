//! Turn per-line voice embeddings into a speaker number for every transcript line.
//!
//! The recording's shared average voice is mostly removed first (`cluster::CENTERING`), so the
//! room and microphone do not pull every voice together. Lines long enough to carry a reliable
//! voice are clustered; the number of speakers comes from the similarity graph's eigenvalues
//! (or the tree's biggest jump for small meetings). Then every measured line moves to its
//! nearest voice until the voices stop changing. Lines too short to measure at all take the
//! speaker of the line next to them. Remembered voices are averaged from the original,
//! uncentred embeddings, so they stay comparable across meetings.

use super::cluster::{
    average_linkage, cosine_distances, cosine_similarity, eigengap_num_speakers, estimate_num_speakers, normalized,
    partially_centered, CENTERING, SINGLE_SPEAKER_TOP_DISTANCE,
};

/// At most this many refinement passes (each line moves to its nearest voice, voices are
/// recomputed). Real meetings settle in a handful.
const REFINE_PASSES: usize = 10;

#[derive(Debug, Clone)]
pub struct Options {
    /// Exact number of speakers, when the user knows it. `None` estimates it.
    pub num_speakers: Option<usize>,
    /// Lines at least this long (seconds) are used to find the voices.
    pub min_cluster_secs: f64,
    /// Upper bound for the automatic estimate.
    pub max_speakers: usize,
    /// Cluster at most this many lines (spread evenly); the rest join the nearest voice.
    pub max_cluster_items: usize,
}

impl Default for Options {
    fn default() -> Self {
        Self { num_speakers: None, min_cluster_secs: 1.0, max_speakers: 8, max_cluster_items: 800 }
    }
}

/// One transcript line: how long it is, and its voice embedding if it was long enough to measure.
#[derive(Debug, Clone)]
pub struct LineInput {
    pub duration: f64,
    /// L2-normalised voice embedding, or `None` for lines too short to measure.
    pub embedding: Option<Vec<f32>>,
}

/// A speaker's average voice: a unit-length embedding and how many lines it was averaged from.
pub type Voice = (Vec<f32>, usize);

#[derive(Debug, Clone, PartialEq)]
pub struct Labeling {
    /// Speaker index for each line (0-based, numbered by first appearance in the meeting).
    pub labels: Vec<usize>,
    pub num_speakers: usize,
    /// Average voice of each speaker (index = speaker), or `None` if none of their lines could be
    /// measured. Used to recognise the same person in later meetings.
    pub voices: Vec<Option<Voice>>,
}

/// Keep only embeddings the clustering can trust: finite, non-zero, and all the same length.
fn usable_lines(lines: &[LineInput]) -> Vec<LineInput> {
    let dim = lines.iter().filter_map(|l| l.embedding.as_ref()).find(|e| !e.is_empty()).map(Vec::len);
    lines
        .iter()
        .map(|line| LineInput {
            duration: if line.duration.is_finite() { line.duration.max(0.0) } else { 0.0 },
            embedding: line.embedding.clone().filter(|e| {
                Some(e.len()) == dim && e.iter().all(|v| v.is_finite()) && e.iter().any(|v| *v != 0.0)
            }),
        })
        .collect()
}

pub fn assign_speakers(lines: &[LineInput], opts: &Options) -> Labeling {
    let lines = &usable_lines(lines);
    if lines.is_empty() {
        return Labeling { labels: Vec::new(), num_speakers: 0, voices: Vec::new() };
    }

    // Measured lines, with the recording's shared voice mostly removed
    let measured: Vec<usize> = (0..lines.len()).filter(|&i| lines[i].embedding.is_some()).collect();
    if measured.is_empty() {
        // Nothing measurable: one speaker.
        return Labeling { labels: vec![0; lines.len()], num_speakers: 1, voices: vec![None] };
    }
    let raw: Vec<Vec<f32>> = measured.iter().map(|&i| lines[i].embedding.clone().unwrap()).collect();
    let centered = partially_centered(&raw, CENTERING);
    let mut embedding_of: Vec<Option<&Vec<f32>>> = vec![None; lines.len()];
    for (&i, e) in measured.iter().zip(&centered) {
        embedding_of[i] = Some(e);
    }

    // Lines that can anchor a voice. If none are long enough, use whatever we could measure.
    let mut anchors: Vec<usize> = measured.iter().copied().filter(|&i| lines[i].duration >= opts.min_cluster_secs).collect();
    if anchors.is_empty() {
        anchors = measured.clone();
    }
    if anchors.len() > opts.max_cluster_items.max(2) {
        let step = anchors.len().div_ceil(opts.max_cluster_items.max(2));
        anchors = anchors.into_iter().step_by(step).collect();
    }

    let embeddings: Vec<Vec<f32>> = anchors.iter().map(|&i| embedding_of[i].unwrap().clone()).collect();
    let tree = average_linkage(&cosine_distances(&embeddings), embeddings.len());
    let k = match opts.num_speakers {
        Some(k) => k.clamp(1, embeddings.len()),
        None => {
            // One voice or several is judged on the original voices: centring would make even a
            // single speaker look spread out.
            let raw_anchors: Vec<Vec<f32>> = anchors.iter().map(|&i| lines[i].embedding.clone().unwrap()).collect();
            let raw_tree = average_linkage(&cosine_distances(&raw_anchors), raw_anchors.len());
            let heights = raw_tree.heights();
            if heights.last().map_or(true, |&top| top < SINGLE_SPEAKER_TOP_DISTANCE) {
                1
            } else {
                eigengap_num_speakers(&embeddings, opts.max_speakers)
                    .unwrap_or_else(|| estimate_num_speakers(&raw_tree, opts.max_speakers))
            }
        }
    };
    let anchor_labels = tree.labels_for_k(k);
    let k = anchor_labels.iter().max().map_or(1, |m| m + 1);

    // One starting voice per cluster, then refine over every measured line
    let dim = embeddings[0].len();
    let mut sums = vec![vec![0.0f32; dim]; k];
    for (emb, &label) in embeddings.iter().zip(&anchor_labels) {
        sums[label].iter_mut().zip(emb).for_each(|(c, e)| *c += e);
    }
    let start: Vec<Vec<f32>> = sums.into_iter().map(normalized).collect();
    let durations: Vec<f64> = measured.iter().map(|&i| lines[i].duration).collect();
    let centroids = refine_centroids(&centered, &durations, start.clone(), opts.min_cluster_secs, REFINE_PASSES);

    let mut labels: Vec<Option<usize>> = vec![None; lines.len()];
    for (&i, e) in measured.iter().zip(&centered) {
        labels[i] = Some(nearest(e, &centroids));
    }
    // A count the person asked for is kept: if refining left a speaker with no lines, the tree's
    // own grouping (which always has k speakers) labels the anchors instead.
    if opts.num_speakers.is_some() && (0..k).any(|c| !labels.contains(&Some(c))) {
        for (&i, e) in measured.iter().zip(&centered) {
            labels[i] = Some(nearest(e, &start));
        }
        for (&anchor, &label) in anchors.iter().zip(&anchor_labels) {
            labels[anchor] = Some(label);
        }
    }
    // Unmeasurable lines: whoever was speaking just before, else just after
    for i in 0..lines.len() {
        if labels[i].is_none() {
            labels[i] = labels[..i].iter().rev().flatten().next().copied().or_else(|| labels[i + 1..].iter().flatten().next().copied());
        }
    }

    // Number speakers in order of first appearance so "Speaker 1" is whoever talks first
    let mut order: Vec<usize> = Vec::new();
    let labels: Vec<usize> = labels
        .into_iter()
        .map(|l| {
            let l = l.unwrap_or(0);
            order.iter().position(|&o| o == l).unwrap_or_else(|| {
                order.push(l);
                order.len() - 1
            })
        })
        .collect();
    let num_speakers = order.len().max(1);
    let voices = speaker_voices(lines, &labels, num_speakers, opts.min_cluster_secs);
    Labeling { num_speakers, labels, voices }
}

/// Index of the most similar centroid.
fn nearest(embedding: &[f32], centroids: &[Vec<f32>]) -> usize {
    (0..centroids.len())
        .max_by(|&a, &b| cosine_similarity(embedding, &centroids[a]).total_cmp(&cosine_similarity(embedding, &centroids[b])))
        .unwrap_or(0)
}

/// Move every point to its nearest centroid and recompute the centroids (from the points at
/// least `min_secs` long where a voice has any), until nothing changes or `passes` runs out. A
/// centroid that loses all its points stays where it was.
fn refine_centroids(points: &[Vec<f32>], durations: &[f64], mut centroids: Vec<Vec<f32>>, min_secs: f64, passes: usize) -> Vec<Vec<f32>> {
    let Some(dim) = points.first().map(Vec::len) else { return centroids };
    for _ in 0..passes {
        let assigned: Vec<usize> = points.iter().map(|p| nearest(p, &centroids)).collect();
        let next: Vec<Vec<f32>> = (0..centroids.len())
            .map(|c| {
                let mine: Vec<usize> = (0..points.len()).filter(|&i| assigned[i] == c).collect();
                let solid: Vec<usize> = mine.iter().copied().filter(|&i| durations[i] >= min_secs).collect();
                let chosen = if solid.is_empty() { mine } else { solid };
                if chosen.is_empty() {
                    return centroids[c].clone();
                }
                let mut sum = vec![0.0f32; dim];
                for &i in &chosen {
                    sum.iter_mut().zip(&points[i]).for_each(|(acc, v)| *acc += v);
                }
                normalized(sum)
            })
            .collect();
        if next == centroids {
            break;
        }
        centroids = next;
    }
    centroids
}

/// Average the measured lines of each speaker, preferring lines long enough to be reliable.
fn speaker_voices(lines: &[LineInput], labels: &[usize], num_speakers: usize, min_secs: f64) -> Vec<Option<Voice>> {
    (0..num_speakers)
        .map(|speaker| {
            let measured: Vec<(&Vec<f32>, f64)> = lines
                .iter()
                .zip(labels)
                .filter(|(_, &label)| label == speaker)
                .filter_map(|(line, _)| line.embedding.as_ref().map(|e| (e, line.duration)))
                .collect();
            let solid: Vec<&Vec<f32>> = measured.iter().filter(|(_, d)| *d >= min_secs).map(|(e, _)| *e).collect();
            let chosen = if solid.is_empty() { measured.iter().map(|(e, _)| *e).collect() } else { solid };
            let first = chosen.first()?;
            let mut sum = vec![0.0f32; first.len()];
            for embedding in &chosen {
                sum.iter_mut().zip(embedding.iter()).for_each(|(acc, v)| *acc += v);
            }
            Some((normalized(sum), chosen.len()))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Rng(u64);
    impl Rng {
        fn next_f32(&mut self) -> f32 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            ((self.0 >> 11) as f64 / (1u64 << 53) as f64) as f32 * 2.0 - 1.0
        }
    }

    /// One line per entry of `pattern` (the voice speaking it), each a noisy unit vector around
    /// that voice. Voices point along different axes, so they are clearly distinct by construction.
    fn conversation(pattern: &[usize], spread: f32, seed: u64, durations: impl Fn(usize) -> f64) -> (Vec<LineInput>, Vec<usize>) {
        let k = pattern.iter().max().unwrap() + 1;
        let mut rng = Rng(seed);
        let protos: Vec<Vec<f32>> = (0..k).map(|v| (0..16).map(|d| if d == v { 1.0 } else { 0.0 }).collect()).collect();
        let lines = pattern
            .iter()
            .enumerate()
            .map(|(i, &v)| LineInput {
                duration: durations(i),
                embedding: Some(normalized(protos[v].iter().map(|x| x + spread * rng.next_f32()).collect())),
            })
            .collect();
        (lines, pattern.to_vec())
    }

    fn same_partition(a: &[usize], b: &[usize]) -> bool {
        (0..a.len()).all(|i| (0..a.len()).all(|j| (a[i] == a[j]) == (b[i] == b[j])))
    }

    const TURNS: [usize; 24] = [0, 1, 2, 0, 1, 1, 2, 0, 2, 1, 0, 0, 1, 2, 2, 0, 1, 0, 2, 1, 1, 0, 2, 0];

    #[test]
    fn a_requested_speaker_count_is_kept_even_when_two_voices_sound_alike() {
        // Two clear voices, but the person says there were three: refinement must not merge
        // the third back into the others.
        let pattern: Vec<usize> = (0..40).map(|i| i % 2).collect();
        let (lines, _) = conversation(&pattern, 0.2, 11, |_| 2.0);
        let labeling = assign_speakers(&lines, &Options { num_speakers: Some(3), ..Options::default() });
        assert_eq!(labeling.num_speakers, 3);
        let distinct: std::collections::BTreeSet<usize> = labeling.labels.iter().copied().collect();
        assert_eq!(distinct.len(), 3, "every requested speaker has lines: {:?}", labeling.labels);
    }

    #[test]
    fn labels_are_numbered_by_first_appearance() {
        // The first line is spoken by voice 2, so it must come out as speaker 0
        let pattern: Vec<usize> = TURNS.iter().map(|v| 2 - v).collect();
        let (lines, truth) = conversation(&pattern, 0.15, 3, |_| 3.0);
        let result = assign_speakers(&lines, &Options::default());
        assert_eq!(result.num_speakers, 3);
        assert_eq!(result.labels[0], 0);
        assert!(same_partition(&result.labels, &truth));
        let mut seen = vec![];
        for &l in &result.labels {
            if !seen.contains(&l) {
                seen.push(l);
            }
        }
        assert_eq!(seen, vec![0, 1, 2], "new speakers appear as 0, 1, 2 in order");
    }

    #[test]
    fn a_known_speaker_count_overrides_the_estimate() {
        let (lines, _) = conversation(&TURNS, 0.15, 4, |_| 3.0);
        assert_eq!(assign_speakers(&lines, &Options::default()).num_speakers, 3);
        assert_eq!(assign_speakers(&lines, &Options { num_speakers: Some(2), ..Options::default() }).num_speakers, 2);
        assert_eq!(assign_speakers(&lines, &Options { num_speakers: Some(1), ..Options::default() }).num_speakers, 1);
        // Asking for more voices than there are lines is capped, never a panic
        assert!(assign_speakers(&lines[..3], &Options { num_speakers: Some(9), ..Options::default() }).num_speakers <= 3);
    }

    #[test]
    fn short_lines_join_the_nearest_voice_and_unmeasurable_ones_follow_their_neighbour() {
        // Every third line is short; two of those could not be measured at all
        let (mut lines, truth) = conversation(&TURNS, 0.12, 5, |i| if i % 3 == 2 { 0.6 } else { 3.0 });
        let unmeasured = [5usize, 11];
        for &i in &unmeasured {
            lines[i].embedding = None;
        }
        let result = assign_speakers(&lines, &Options::default());
        assert_eq!(result.num_speakers, 3);
        for (i, (&got, &want)) in result.labels.iter().zip(&truth).enumerate() {
            if unmeasured.contains(&i) {
                assert_eq!(got, result.labels[i - 1], "unmeasurable line {i} takes the previous speaker");
            } else {
                // compare via the partition of measurable lines
                let j = (0..lines.len()).find(|&j| !unmeasured.contains(&j) && truth[j] == want).unwrap();
                assert_eq!(got, result.labels[j], "line {i}");
            }
        }
    }

    #[test]
    fn one_voice_throughout_is_one_speaker() {
        let (lines, _) = conversation(&[0; 20], 0.25, 6, |_| 2.5);
        let result = assign_speakers(&lines, &Options::default());
        assert_eq!(result.num_speakers, 1);
        assert!(result.labels.iter().all(|&l| l == 0));
    }

    #[test]
    fn nothing_measurable_means_one_speaker_and_empty_input_is_empty() {
        let lines = vec![LineInput { duration: 0.2, embedding: None }; 4];
        assert_eq!(
            assign_speakers(&lines, &Options::default()),
            Labeling { labels: vec![0; 4], num_speakers: 1, voices: vec![None] }
        );
        assert_eq!(assign_speakers(&[], &Options::default()).labels.len(), 0);
    }

    #[test]
    fn only_short_lines_still_get_clustered() {
        let (lines, truth) = conversation(&TURNS, 0.12, 7, |_| 0.5);
        let result = assign_speakers(&lines, &Options::default());
        assert!(same_partition(&result.labels, &truth));
    }

    #[test]
    fn very_long_meetings_are_subsampled_for_clustering_but_every_line_is_labelled() {
        let pattern: Vec<usize> = (0..300).map(|i| (i / 3) % 3).collect();
        let (lines, truth) = conversation(&pattern, 0.12, 8, |_| 2.0);
        let result = assign_speakers(&lines, &Options { max_cluster_items: 40, ..Options::default() });
        assert_eq!(result.labels.len(), 300);
        assert!(same_partition(&result.labels, &truth));
    }

    #[test]
    fn each_speaker_gets_an_average_voice_from_their_reliable_lines() {
        // Three voices along separate axes; short lines (0.6 s) must not count towards the voice
        let (lines, _) = conversation(&TURNS, 0.1, 9, |i| if i % 4 == 3 { 0.6 } else { 3.0 });
        let result = assign_speakers(&lines, &Options::default());
        assert_eq!(result.voices.len(), result.num_speakers);
        for (speaker, voice) in result.voices.iter().enumerate() {
            let (embedding, count) = voice.as_ref().expect("every speaker has a voice");
            let reliable = lines.iter().zip(&result.labels).filter(|(l, &lab)| lab == speaker && l.duration >= 1.0).count();
            assert_eq!(*count, reliable, "only reliable lines are averaged");
            assert!((embedding.iter().map(|x| x * x).sum::<f32>() - 1.0).abs() < 1e-4, "unit length");
        }
        // Distinct speakers have distinct voices
        let (a, b) = (result.voices[0].as_ref().unwrap(), result.voices[1].as_ref().unwrap());
        assert!(cosine_similarity(&a.0, &b.0) < 0.5);
    }

    #[test]
    fn a_speaker_with_only_short_lines_still_gets_a_voice() {
        let (lines, _) = conversation(&TURNS, 0.1, 10, |_| 0.5);
        let result = assign_speakers(&lines, &Options::default());
        assert!(result.voices.iter().all(|v| v.is_some()));
    }

    #[test]
    fn corrupt_embeddings_are_ignored_instead_of_trusted_or_crashing() {
        let (mut lines, truth) = conversation(&TURNS, 0.1, 11, |_| 3.0);
        lines[2].embedding = Some(vec![f32::NAN; 16]); // model produced garbage
        lines[5].embedding = Some(vec![0.0; 16]); // silent / degenerate
        lines[7].embedding = Some(vec![1.0; 3]); // wrong dimension (a different model)
        lines[9].duration = f64::NAN;
        let result = assign_speakers(&lines, &Options::default());
        assert_eq!(result.labels.len(), lines.len());
        assert_eq!(result.num_speakers, 3);
        // Every healthy line is still grouped correctly
        let healthy: Vec<usize> = (0..lines.len()).filter(|i| ![2, 5, 7, 9].contains(i)).collect();
        for &i in &healthy {
            for &j in &healthy {
                assert_eq!(result.labels[i] == result.labels[j], truth[i] == truth[j], "lines {i} and {j}");
            }
        }
        assert!(result.voices.iter().flatten().all(|(v, _)| v.iter().all(|x| x.is_finite())));
    }

    #[test]
    fn refinement_pulls_a_misplaced_voice_back_to_its_own_lines() {
        // Two voices; the first starting centroid sits halfway between them
        let (lines, truth) = conversation(&[0, 1, 0, 1, 0, 1, 0, 1, 0, 1], 0.1, 12, |_| 2.0);
        let points: Vec<Vec<f32>> = lines.iter().map(|l| l.embedding.clone().unwrap()).collect();
        let durations: Vec<f64> = lines.iter().map(|l| l.duration).collect();
        let halfway = normalized(points[0].iter().zip(&points[1]).map(|(a, b)| a + b).collect());
        let start = vec![halfway, points[1].clone()];
        let centroids = refine_centroids(&points, &durations, start, 1.0, 10);
        let labels: Vec<usize> = points.iter().map(|p| nearest(p, &centroids)).collect();
        assert_eq!(labels.iter().filter(|&&l| l == 0).count(), 5, "{labels:?}");
        assert!(same_partition(&labels, &truth));
        // Nothing to move: refinement leaves the centroids where they were
        assert_eq!(refine_centroids(&points, &durations, centroids.clone(), 1.0, 10), centroids);
    }
}
