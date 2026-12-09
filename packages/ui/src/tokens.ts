// Dark design tokens taken unchanged from legacy/extension/styles.css and the
// extension's in-page overlay. The new dashboard is built from these values so it
// keeps the original Maths AI look. tokens.test.ts checks they still match.

export const colors = {
  background: "#0b0d12",
  surface: "#12151d",
  surfaceRaised: "#191e29",
  surfaceInput: "#141923",
  brandIcon: "#262b38",
  border: "#272d3a",
  borderSubtle: "#202531",
  borderInput: "#303848",
  borderFocus: "#8794b2",
  text: "#f5f6fa",
  textStrong: "#e7e9f0",
  textMuted: "#a5adbd",
  textSubtle: "#8d95a6",
  textFaint: "#70798b",
  primary: "#f3f4f8",
  primaryHover: "#dfe2ea",
  onPrimary: "#11141b",
  accent: "#b9b2ff",
  success: "#57d69a",
  successText: "#69d8a0",
  warning: "#f0b96b",
  danger: "#ff8585",
} as const;

export const gradients = {
  card: `linear-gradient(145deg, ${colors.surfaceRaised}, ${colors.surface})`,
} as const;

export const radii = {
  button: "9px",
  primaryButton: "11px",
  brandIcon: "12px",
  card: "15px",
} as const;

export const fontFamily =
  'Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

export type ColorToken = keyof typeof colors;

/** CSS custom properties, e.g. --mai-color-background, for use in the web app's global stylesheet. */
export function toCssVariables(): string {
  const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
  const lines = [
    ...Object.entries(colors).map(([k, v]) => `  --mai-color-${kebab(k)}: ${v};`),
    ...Object.entries(radii).map(([k, v]) => `  --mai-radius-${kebab(k)}: ${v};`),
    `  --mai-gradient-card: ${gradients.card};`,
    `  --mai-font-family: ${fontFamily};`,
  ];
  return `:root {\n  color-scheme: dark;\n${lines.join("\n")}\n}\n`;
}
