import { BrowserMultiFormatReader, IScannerControls } from "@zxing/browser";

/** 摄像头二维码扫描器：持续解码，每识别到一帧回调一次 */
export class QRScanner {
  private reader = new BrowserMultiFormatReader();
  private controls: IScannerControls | null = null;
  private video: HTMLVideoElement | null = null;

  /**
   * 打开摄像头并开始扫描
   * @param video <video> 元素（用于显示预览）
   * @param onResult 每次成功解码的回调
   */
  async start(
    video: HTMLVideoElement,
    onResult: (text: string) => void
  ): Promise<void> {
    this.video = video;
    const constraints: MediaStreamConstraints = {
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    };
    this.controls = await this.reader.decodeFromConstraints(
      constraints,
      video,
      (result) => {
        if (result) onResult(result.getText());
      }
    );
    // 部分环境下需要手动播放
    try {
      await video.play();
    } catch {
      /* ignore */
    }
  }

  stop(): void {
    this.controls?.stop();
    this.controls = null;
    // 释放摄像头流
    if (this.video?.srcObject) {
      const stream = this.video.srcObject as MediaStream;
      stream.getTracks().forEach((t) => t.stop());
      this.video.srcObject = null;
    }
    this.video = null;
  }
}
