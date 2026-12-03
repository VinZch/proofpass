type QRCode = {
  addData(data: string): void;
  make(): void;
  getModuleCount(): number;
  createDataURL(cellSize?: number, margin?: number): string;
};
declare function qrcode(typeNumber: number, errorCorrectionLevel: 'L' | 'M' | 'Q' | 'H'): QRCode;
export default qrcode;
