import QRCode from "qrcode";

/**
 * Render a QR for `text` as a crisp, theme-friendly SVG string. Backed by the
 * well-tested `qrcode` library (error-correction level M) so the codes are
 * reliably scannable; we just re-skin the output to the app's warm palette.
 */
export async function qrSvg(
  text: string,
  opts: { size?: number; margin?: number } = {}
): Promise<string> {
  const svg = await QRCode.toString(text, {
    type: "svg",
    errorCorrectionLevel: "M",
    margin: opts.margin ?? 4,
    width: opts.size ?? 220,
    color: { dark: "#2a2620", light: "#ffffff" },
  });
  // Add an accessible label for screen readers.
  return svg.replace(
    "<svg ",
    `<svg role="img" aria-label="QR code linking to ${text}" `
  );
}
