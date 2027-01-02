//! The office furniture: one cat behind one table, drawn in code from the owner's sketch.

use crate::state::Mood;
use eframe::egui::{Color32, Painter, Pos2, Rect, Shape, Stroke, StrokeKind, Vec2, pos2, vec2};

pub const INK: Color32 = Color32::from_rgb(11, 9, 16);
pub const PANEL: Color32 = Color32::from_rgb(21, 18, 29);
pub const RAISED: Color32 = Color32::from_rgb(35, 30, 49);
pub const LINE: Color32 = Color32::from_rgb(92, 79, 130);
pub const VIOLET: Color32 = Color32::from_rgb(201, 182, 255);
pub const DIM: Color32 = Color32::from_rgb(143, 126, 190);
pub const TEXT: Color32 = Color32::from_rgb(245, 242, 255);
pub const SOFT: Color32 = Color32::from_rgb(184, 175, 205);

fn limb(p: &Painter, from: Pos2, to: Pos2, width: f32, color: Color32) {
    p.line_segment([from, to], Stroke::new(width, color));
    p.circle_filled(to, width / 2.0, color);
    p.circle_filled(from, width / 2.0, color);
}

/// Draws a cat whose chin rests just above `table`'s top edge. `t` is the time in seconds.
pub fn desk(p: &Painter, table: Rect, mood: Mood, hover: bool, t: f64) {
    let t = t as f32;
    let bob = if mood == Mood::Working { (t * 5.0).sin() * 1.2 } else { 0.0 };
    let c = pos2(table.center().x, table.top() - 36.0 + bob);
    let fur = if mood == Mood::Ready { DIM } else { VIOLET };

    // Body, then ears, then head, so the seams are hidden.
    p.rect_filled(Rect::from_min_max(pos2(c.x - 20.0, c.y + 8.0), pos2(c.x + 20.0, table.top() + 4.0)), 12.0, fur);
    for side in [-1.0, 1.0] {
        let ear = vec![c + vec2(side * 27.0, -4.0), c + vec2(side * 25.0, -37.0), c + vec2(side * 4.0, -20.0)];
        p.add(Shape::convex_polygon(ear, fur, Stroke::new(3.0, fur)));
        let inner = vec![c + vec2(side * 22.0, -14.0), c + vec2(side * 21.5, -28.0), c + vec2(side * 11.0, -20.0)];
        p.add(Shape::convex_polygon(inner, INK.gamma_multiply(0.35), Stroke::NONE));
    }
    p.add(Shape::ellipse_filled(c, vec2(30.0, 24.0), fur));

    // Face.
    let look = if mood == Mood::Working { vec2((t * 1.3).sin() * 1.5, 2.5) } else { Vec2::ZERO };
    for side in [-1.0, 1.0] {
        let eye = c + vec2(side * 11.0, -1.0) + look;
        match mood {
            Mood::Ready => {
                let arc = (0..=8).map(|i| {
                    let a = std::f32::consts::PI * (1.0 + i as f32 / 8.0);
                    eye + vec2(a.cos() * 4.5, a.sin() * 4.0 + 2.0)
                });
                p.line(arc.collect(), Stroke::new(2.4, INK));
            }
            Mood::Working => {
                p.circle_filled(eye, 3.0, INK);
            }
            Mood::Waiting => {
                p.circle_filled(eye, 4.6, INK);
                p.circle_filled(eye + vec2(1.5, -1.6), 1.4, TEXT);
            }
        }
    }
    let m = c + vec2(0.0, 8.0) + look * 0.6;
    if mood == Mood::Waiting {
        p.circle_filled(m + vec2(0.0, 2.0), 3.0, INK);
    } else {
        for side in [-1.0, 1.0] {
            p.line(vec![m, m + vec2(side * 2.5, 2.4), m + vec2(side * 5.5, 0.8)], Stroke::new(1.8, INK));
        }
    }

    p.rect(table, 14.0, if hover { RAISED } else { PANEL }, Stroke::new(if mood == Mood::Waiting { 2.5 } else { 1.5 }, if mood == Mood::Ready { LINE } else { VIOLET }), StrokeKind::Inside);

    // Arms go over the table edge. A waiting cat raises one high.
    let edge = table.top() + 1.0;
    match mood {
        Mood::Waiting => {
            let wave = (t * 4.0).sin() * 4.0;
            let (elbow, paw) = (pos2(c.x + 42.0, edge - 22.0), c + vec2(43.0 + wave, -24.0));
            limb(p, pos2(c.x + 20.0, edge - 9.0), elbow, 11.0, fur);
            limb(p, elbow, paw, 11.0, fur);
            p.circle_filled(paw, 8.5, fur);
            limb(p, pos2(c.x - 24.0, edge - 8.0), pos2(c.x - 32.0, edge), 11.0, fur);
        }
        _ => {
            for (side, phase) in [(-1.0, 0.0), (1.0, std::f32::consts::PI)] {
                let tap = if mood == Mood::Working { (t * 14.0 + phase).sin().max(0.0) * 5.0 } else { 0.0 };
                let reach = if mood == Mood::Working { 13.0 } else { 32.0 };
                limb(p, pos2(c.x + side * 24.0, edge - 10.0), pos2(c.x + side * reach, edge - tap), 11.0, fur);
            }
        }
    }
    if mood == Mood::Working {
        let keys = Rect::from_center_size(pos2(c.x, edge + 8.0), vec2(56.0, 7.0));
        p.rect(keys, 3.0, INK, Stroke::new(1.2, VIOLET), StrokeKind::Inside);
    }
}

/// A small letter on its way between two tables.
pub fn letter(p: &Painter, from: Pos2, to: Pos2, progress: f32) {
    let k = progress * progress * (3.0 - 2.0 * progress);
    let at = from.lerp(to, k) - vec2(0.0, (k * std::f32::consts::PI).sin() * 50.0);
    let r = Rect::from_center_size(at, vec2(34.0, 23.0));
    p.rect(r, 4.0, TEXT, Stroke::new(1.5, INK), StrokeKind::Outside);
    p.line(vec![r.left_top() + vec2(2.0, 2.0), r.center() + vec2(0.0, 3.0), r.right_top() + vec2(-2.0, 2.0)], Stroke::new(2.0, INK));
}
