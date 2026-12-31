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
    errorCorrectionLevel: "M", // 中等纠错(15%) => 提升摄像头识别成功率（屏幕反光/对焦/摩尔纹）
    color: { dark: "#0b0d12", light: "#ffffff" },
  });
}
