---
version: alpha
name: Webflow Modern
description: A crisp, editorial SaaS system with bold type, bright blue accents, and minimal chrome.
colors:
  primary: "#146EF5"
  secondary: "#080808"
  tertiary: "#E0E0E0"
  neutral: "#FFFFFF"
  surface: "#F7F7F7"
  on-surface: "#080808"
  error: "#D92D20"
  primary-60: "#5A98F7"
  primary-70: "#2F7CF6"
  primary-90: "#0F54C1"
typography:
  headline-display:
    fontFamily: WF Visual Sans Variable
    fontSize: 80px
    fontWeight: 600
    lineHeight: 83.2px
    letterSpacing: -0.8px
  headline-lg:
    fontFamily: WF Visual Sans Variable
    fontSize: 56px
    fontWeight: 600
    lineHeight: 58.24px
    letterSpacing: 0px
  headline-md:
    fontFamily: WF Visual Sans Variable
    fontSize: 32px
    fontWeight: 600
    lineHeight: 38.4px
    letterSpacing: 0px
  headline-sm:
    fontFamily: WF Visual Sans Variable
    fontSize: 18px
    fontWeight: 600
    lineHeight: 22px
    letterSpacing: 0px
  body-lg:
    fontFamily: WF Visual Sans Variable
    fontSize: 18px
    fontWeight: 400
    lineHeight: 28px
    letterSpacing: 0px
  body-md:
    fontFamily: WF Visual Sans Variable
    fontSize: 16px
    fontWeight: 400
    lineHeight: 25.6px
    letterSpacing: 0px
  body-sm:
    fontFamily: WF Visual Sans Variable
    fontSize: 14px
    fontWeight: 400
    lineHeight: 20px
    letterSpacing: 0px
  label-lg:
    fontFamily: WF Visual Sans Variable
    fontSize: 16px
    fontWeight: 500
    lineHeight: 25.6px
    letterSpacing: 0px
  label-md:
    fontFamily: WF Visual Sans Variable
    fontSize: 14px
    fontWeight: 500
    lineHeight: 20px
    letterSpacing: 0px
  label-sm:
    fontFamily: WF Visual Sans Variable
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 0.02em
  nav-link:
    fontFamily: WF Visual Sans Variable
    fontSize: 16px
    fontWeight: 500
    lineHeight: 24px
    letterSpacing: 0px
  overline:
    fontFamily: WF Visual Sans Variable
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 0.08em
rounded:
  none: 0px
  sm: 4px
  md: 8px
  lg: 12px
  xl: 24px
  full: 9999px
spacing:
  xs: 6px
  sm: 16px
  md: 24px
  lg: 48px
  xl: 80px
  gutter: 24px
  section: 80px
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.neutral}"
    typography: "{typography.label-md}"
    rounded: "{rounded.sm}"
    padding: "16px 24px"
    height: "51px"
    width: "135px"
  button-primary-hover:
    backgroundColor: "{colors.primary-70}"
    textColor: "{colors.neutral}"
    rounded: "{rounded.sm}"
    padding: "16px 24px"
  button-secondary:
    backgroundColor: "transparent"
    textColor: "{colors.on-surface}"
    typography: "{typography.label-md}"
    rounded: "{rounded.sm}"
    padding: "16px 24px"
    height: "51px"
    width: "135px"
  button-tertiary:
    backgroundColor: "transparent"
    textColor: "{colors.on-surface}"
    typography: "{typography.body-md}"
    rounded: "{rounded.none}"
    padding: "0px"
  card:
    backgroundColor: "{colors.neutral}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.md}"
    padding: "16px"
  input:
    backgroundColor: "{colors.neutral}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.sm}"
    padding: "12px 14px"
  chip:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.full}"
    padding: "6px 12px"
---

# Webflow Modern

## Overview
Webflow presents a confident, product-led SaaS personality: modern, precise, and highly polished. The experience feels spacious and editorial rather than dense, with large hero type, restrained surfaces, and strong blue accents guiding attention. It is aimed at professional teams that value clarity, credibility, and a premium, utility-first feel.

## Colors
- **Primary (#146EF5):** A vivid Webflow blue used for primary calls to action, active states, and key accents. It is energetic but controlled, giving the interface its most recognizable brand signal.
- **Secondary (#080808):** An near-black ink used for main text, navigation, and high-contrast UI labels. It anchors the layout and keeps the system sharp against the white canvas.
- **Tertiary (#E0E0E0):** A soft neutral border and divider color used for cards, fields, and subtle separation. It keeps surfaces clean without adding visual weight.
- **Neutral (#FFFFFF):** The dominant background and component fill color. White space is a major part of the brand expression and helps the dense product content breathe.
- **Surface (#F7F7F7):** A very light off-white used for muted panels, chips, and non-primary containers. It creates slight tonal layering without introducing shadow-heavy depth.
- **On-surface (#080808):** The standard readable foreground color on light backgrounds. It mirrors the primary text color for consistency across components.
- **Error (#D92D20):** A reserved alert tone for destructive actions and validation states. It should remain sparing so the system preserves its calm, confident tone.
- **Primary variants (#5A98F7, #2F7CF6, #0F54C1):** Supporting blues for hover, active, and pressed states. These should stay close to the core accent rather than drifting into secondary hues.

## Typography
The system is built on WF Visual Sans Variable, with a clean sans-serif fallback stack for resilience. Headlines are bold, compact, and highly legible, with the display level using a tight negative letter-spacing to create a strong landing-page presence. Body copy stays neutral at 16px with comfortable line height, while labels and navigation lean on medium weight for crisp hierarchy.

Use the largest headline styles for hero statements and section leads, then step down to 32px and 18px for supporting content and card titles. Labels are slightly heavier than body text to help buttons, nav links, and form controls read clearly at small sizes. Uppercase treatment is not a dominant pattern here; when used, it should feel restrained and rely on subtle letter spacing rather than aggressive styling.

## Layout
The layout is wide, airy, and centered around a fixed-max-width desktop frame with generous side padding. Vertical rhythm is built from an 80px section scale, with intermediate spacing at 48px, 24px, 16px, and 6px for fine-tuning. Large hero blocks, followed by spaced card rows and logo bands, create a layered landing-page flow without relying on a complex grid visibly.

Cards and content modules should maintain consistent internal padding of 16px, with larger sections using at least 24px gutters between columns and media blocks. The system favors horizontal breathing room over dense stacking, so align content to clear edges and avoid crowding adjacent modules. Small UI controls such as selects and buttons should preserve the same measured spacing language to keep the page calm.

## Elevation & Depth
The interface is intentionally flat. Depth is communicated through contrast, borders, and scale rather than shadows, which keeps the brand crisp and modern. Cards use 1px neutral borders and subtle tonal separation instead of heavy elevation, allowing content and imagery to do the visual work.

This restraint works especially well for a platform brand where trust and clarity matter more than dramatic motion or depth effects. Reserve shadow for exceptional overlays only if truly needed; otherwise rely on outlines, spacing, and vivid blue accents to establish hierarchy.

## Shapes
The shape language is soft but disciplined. Interactive controls use a small 4px radius, while cards step up to 8px for a slightly more open container feel. The result is approachable rather than playful, with enough rounding to feel modern but not so much that it weakens the brand’s precision.

Full-pill shapes should be limited to chips or avatar-related treatments. Avoid overly rounded panels or organic blobs, since the overall system depends on crisp geometry and tidy edges.

## Components
Buttons are compact and consistent. Primary buttons use the brand blue, white text, 16px by 24px padding, and a 4px radius, with a minimum footprint around 135px by 51px. Secondary buttons should remain transparent or neutral with dark text, matching primary size and rhythm so both options feel equally deliberate. Tertiary buttons and text links should be visually minimal, with no filled background and no decorative shadow.

Cards are white, bordered, and lightly padded. Use 8px rounded corners, 1px neutral borders, and no shadow, keeping images, statistics, and supporting text framed but not boxed in. Card content should retain generous internal spacing and use strong typographic contrast for titles and metrics.

Inputs and selects should feel understated and functional. Use a white surface, 4px radius, subtle border treatment, and compact padding; focus states should be clear but not flashy. Dropdowns and inline selectors should blend into the layout and avoid competing with primary CTAs.

Chips and tags should be small, soft, and neutral, with pill shaping and modest horizontal padding. They are best used for filters, status labels, or lightweight metadata. If an icon is needed, keep it small and aligned to the text baseline.

Navigation links should be medium-weight and text-forward, with no heavy chrome. The top bar should feel lightweight, letting the logo and CTA dominate. Avoid overbuilding menus with borders or dense separators; spacing is the main organizing tool.

## Do's and Don'ts
- Do keep the page bright, spacious, and high-contrast.
- Do use WF Visual Sans Variable consistently across headlines, body, and controls.
- Do reserve the blue accent for primary actions and key highlights.
- Do prefer borders and whitespace over shadows for hierarchy.
- Don't introduce heavy gradients, dark surfaces, or dramatic depth effects.
- Don't increase corner radii beyond the soft, minimal system used here.
- Don't make secondary actions visually louder than the primary CTA.
- Don't compress card grids or navigation so tightly that the editorial breathing room is lost.