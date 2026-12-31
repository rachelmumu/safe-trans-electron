import QRCode from "qrcode";

/** 把一段文本渲染为二维码到指定 canvas */
export async function renderQRCode(
  canvas: HTMLCanvasElement,
  text: string,
  size = 360
): Promise<void> {
  await QRCode.toCanvas(canvas, text, {
    width: size,
    margin: 1,
    errorCorrectionLevel: "L", // 最低纠错 => 最大数据容量
    color: { dark: "#0b0d12", light: "#ffffff" },
  });
}
