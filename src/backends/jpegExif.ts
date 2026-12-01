/**
 * 纯本地 TIFF/EXIF 读写与 JPEG/WebP 元数据块提取（零外部依赖，兼容所有浏览器/WebView）。
 *
 * 1. 读取：从 JPEG APP1(Exif\0\0 / XMP) 与 WebP RIFF(EXIF / XMP) 中提取
 *    `UserComment` (0x9286) 与 `ImageDescription` (0x010E)；
 * 2. 写入：将 UTF-8 字符串按标准 Exif 2.3 `UNICODE\0` (UTF-16BE) 或 UTF-8 写入
 *    JPEG APP1 `UserComment`，供「JPG 省空间压缩 + 保留元数据」子开关无损嵌入。
 */

export interface ExifExtractedStrings {
  userComment: string;
  imageDescription: string;
  xmpText: string;
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });
const latin1Decoder = new TextDecoder('iso-8859-1');

function decodeUtf16(bytes: Uint8Array, littleEndian: boolean): string {
  const len = bytes.byteLength & ~1;
  if (!len) return '';
  const view = new DataView(bytes.buffer, bytes.byteOffset, len);
  let out = '';
  for (let i = 0; i < len; i += 2) {
    const code = view.getUint16(i, littleEndian);
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out;
}

function trimNulls(text: string): string {
  return text.replace(/\u0000+$/g, '').trim();
}

/** 解码 TIFF UserComment (Tag 0x9286)：前 8 字节为字符集标识。 */
export function decodeExifUserComment(raw: Uint8Array, tiffLittleEndian = false): string {
  if (raw.byteLength === 0) return '';
  if (raw.byteLength >= 8) {
    const prefix = latin1Decoder.decode(raw.subarray(0, 8));
    const body = raw.subarray(8);
    if (prefix.startsWith('UNICODE')) {
      // 标准 Exif UNICODE 头：检测 BOM，无 BOM 时优先尝试大端（A1111/piexifjs 惯例）或 TIFF 字节序
      if (body.byteLength >= 2 && body[0] === 0xfe && body[1] === 0xff) {
        return trimNulls(decodeUtf16(body.subarray(2), false));
      }
      if (body.byteLength >= 2 && body[0] === 0xff && body[1] === 0xfe) {
        return trimNulls(decodeUtf16(body.subarray(2), true));
      }
      // 启发式判断 UTF-16BE vs UTF-16LE（JSON/英文提示词在 ASCII 区间高字节为 0）
      let zeroEven = 0;
      let zeroOdd = 0;
      const sample = Math.min(body.byteLength & ~1, 32);
      for (let i = 0; i < sample; i += 2) {
        if (body[i] === 0 && body[i + 1] !== 0) zeroEven++;
        if (body[i + 1] === 0 && body[i] !== 0) zeroOdd++;
      }
      if (zeroEven > zeroOdd) return trimNulls(decodeUtf16(body, false));
      if (zeroOdd > zeroEven) return trimNulls(decodeUtf16(body, true));
      // 某些工具在 UNICODE\0 后直接塞 UTF-8 字节
      const asUtf8 = trimNulls(utf8Decoder.decode(body));
      if (asUtf8.includes('{') || asUtf8.includes(',')) return asUtf8;
      return trimNulls(decodeUtf16(body, tiffLittleEndian));
    }
    if (prefix.startsWith('ASCII')) {
      return trimNulls(utf8Decoder.decode(body));
    }
    if (prefix === '\0\0\0\0\0\0\0\0') {
      return trimNulls(utf8Decoder.decode(body));
    }
  }
  return trimNulls(utf8Decoder.decode(raw));
}

/** 解析裸 TIFF 头（II*\0 或 MM\0* 开头）里的 ImageDescription 与 UserComment。 */
export function parseTiffExifBlock(tiff: Uint8Array): { userComment: string; imageDescription: string } {
  const empty = { userComment: '', imageDescription: '' };
  if (tiff.byteLength < 8) return empty;
  const b0 = tiff[0];
  const b1 = tiff[1];
  let le = false;
  if (b0 === 0x49 && b1 === 0x49) le = true;
  else if (b0 === 0x4d && b1 === 0x4d) le = false;
  else return empty;

  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  if (view.getUint16(2, le) !== 42) return empty;
  const ifd0Offset = view.getUint32(4, le);
  if (ifd0Offset + 2 > tiff.byteLength) return empty;

  let userComment = '';
  let imageDescription = '';

  const readEntryBytes = (entryOffset: number): { tag: number; type: number; count: number; valueOffset: number; raw: Uint8Array | null } => {
    const tag = view.getUint16(entryOffset, le);
    const type = view.getUint16(entryOffset + 2, le);
    const count = view.getUint32(entryOffset + 4, le);
    const typeSize = type === 3 ? 2 : type === 4 ? 4 : type === 5 ? 8 : 1;
    const byteLen = count * typeSize;
    const valuePos = byteLen <= 4 ? entryOffset + 8 : view.getUint32(entryOffset + 8, le);
    if (byteLen > 4 * 1024 * 1024 || valuePos + byteLen > tiff.byteLength) {
      return { tag, type, count, valueOffset: valuePos, raw: null };
    }
    return { tag, type, count, valueOffset: valuePos, raw: tiff.subarray(valuePos, valuePos + byteLen) };
  };

  const scanIfd = (offset: number, depth: number) => {
    if (depth > 2 || offset + 2 > tiff.byteLength) return;
    const count = view.getUint16(offset, le);
    const entriesEnd = offset + 2 + count * 12;
    if (entriesEnd > tiff.byteLength) return;
    for (let i = 0; i < count; i++) {
      const ePos = offset + 2 + i * 12;
      const entry = readEntryBytes(ePos);
      if (entry.tag === 0x010e && entry.raw && !imageDescription) {
        imageDescription = trimNulls(utf8Decoder.decode(entry.raw));
      } else if (entry.tag === 0x9286 && entry.raw && !userComment) {
        userComment = decodeExifUserComment(entry.raw, le);
      } else if (entry.tag === 0x8769) {
        // Exif SubIFD pointer
        const subOffset = view.getUint32(ePos + 8, le);
        scanIfd(subOffset, depth + 1);
      }
    }
  };

  scanIfd(ifd0Offset, 0);
  return { userComment, imageDescription };
}

function extractFromXmpXml(xml: string): string {
  // 常见 XMP UserComment / Description 节点提取
  const m =
    xml.match(/<exif:UserComment[^>]*>[\s\S]*?<rdf:li[^>]*>([\s\S]*?)<\/rdf:li>/i) ??
    xml.match(/<dc:description[^>]*>[\s\S]*?<rdf:li[^>]*>([\s\S]*?)<\/rdf:li>/i) ??
    xml.match(/exif:UserComment="([^"]+)"/i);
  if (!m?.[1]) return '';
  return m[1]
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim();
}

/** 读取 JPEG 二进制中的 APP1 Exif / XMP 文本。 */
export function readJpegExif(bytes: Uint8Array): ExifExtractedStrings {
  const out: ExifExtractedStrings = { userComment: '', imageDescription: '', xmpText: '' };
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return out;
  let pos = 2;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  while (pos + 4 <= bytes.byteLength) {
    if (bytes[pos] !== 0xff) break;
    const marker = bytes[pos + 1];
    if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS (scan data starts)
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      pos += 2;
      continue;
    }
    const segLen = view.getUint16(pos + 2, false);
    if (segLen < 2 || pos + 2 + segLen > bytes.byteLength) break;
    if (marker === 0xe1) {
      const seg = bytes.subarray(pos + 4, pos + 2 + segLen);
      if (
        seg.byteLength > 6 &&
        seg[0] === 0x45 &&
        seg[1] === 0x78 &&
        seg[2] === 0x69 &&
        seg[3] === 0x66 &&
        seg[4] === 0x00 &&
        seg[5] === 0x00
      ) {
        const parsed = parseTiffExifBlock(seg.subarray(6));
        if (parsed.userComment && !out.userComment) out.userComment = parsed.userComment;
        if (parsed.imageDescription && !out.imageDescription) out.imageDescription = parsed.imageDescription;
      } else if (seg.byteLength > 29) {
        const head = latin1Decoder.decode(seg.subarray(0, 29));
        if (head.startsWith('http://ns.adobe.com/xap/1.0/')) {
          const xml = utf8Decoder.decode(seg.subarray(29));
          const xmp = extractFromXmpXml(xml);
          if (xmp && !out.xmpText) out.xmpText = xmp;
        }
      }
    }
    pos += 2 + segLen;
  }
  return out;
}

/** 读取 WebP RIFF 容器中的 EXIF 与 XMP chunk。 */
export function readWebpContainerChunks(bytes: Uint8Array): ExifExtractedStrings {
  const out: ExifExtractedStrings = { userComment: '', imageDescription: '', xmpText: '' };
  if (bytes.byteLength < 12) return out;
  const riff = latin1Decoder.decode(bytes.subarray(0, 4));
  const webp = latin1Decoder.decode(bytes.subarray(8, 12));
  if (riff !== 'RIFF' || webp !== 'WEBP') return out;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 12;
  while (pos + 8 <= bytes.byteLength) {
    const fourcc = latin1Decoder.decode(bytes.subarray(pos, pos + 4));
    const chunkSize = view.getUint32(pos + 4, true);
    const dataStart = pos + 8;
    const dataEnd = dataStart + chunkSize;
    if (dataEnd > bytes.byteLength) break;

    if (fourcc === 'EXIF') {
      let tiff = bytes.subarray(dataStart, dataEnd);
      // 部分工具在 WebP EXIF chunk 开头依然带 Exif\0\0 前缀，兼容剥除
      if (
        tiff.byteLength > 6 &&
        tiff[0] === 0x45 &&
        tiff[1] === 0x78 &&
        tiff[2] === 0x69 &&
        tiff[3] === 0x66 &&
        tiff[4] === 0x00 &&
        tiff[5] === 0x00
      ) {
        tiff = tiff.subarray(6);
      }
      const parsed = parseTiffExifBlock(tiff);
      if (parsed.userComment && !out.userComment) out.userComment = parsed.userComment;
      if (parsed.imageDescription && !out.imageDescription) out.imageDescription = parsed.imageDescription;
    } else if (fourcc === 'XMP ') {
      const xml = utf8Decoder.decode(bytes.subarray(dataStart, dataEnd));
      const xmp = extractFromXmpXml(xml);
      if (xmp && !out.xmpText) out.xmpText = xmp;
    }

    // RIFF chunk 按偶数长度对齐
    pos = dataEnd + (chunkSize & 1);
  }
  return out;
}

/**
 * 将字符串作为标准 Exif `UserComment` (UTF-16BE with `UNICODE\0` header) 注入 JPEG 二进制。
 *
 * 注意：JPEG 单个 APP1 段最大总长 65535 字节（含 2 字节长度头），若超长则截断保护或原样返回原图，
 * 绝不生成损坏的 JPEG。
 */
export function injectJpegUserComment(jpegBytes: Uint8Array, commentText: string): Uint8Array {
  if (!commentText || jpegBytes.byteLength < 4 || jpegBytes[0] !== 0xff || jpegBytes[1] !== 0xd8) {
    return jpegBytes;
  }

  // 编码 UNICODE\0 + UTF-16BE
  const utf16Len = commentText.length * 2;
  const userCommentPayload = new Uint8Array(8 + utf16Len);
  const unicodeHeader = [0x55, 0x4e, 0x49, 0x43, 0x4f, 0x44, 0x45, 0x00]; // "UNICODE\0"
  userCommentPayload.set(unicodeHeader, 0);
  const ucView = new DataView(userCommentPayload.buffer);
  for (let i = 0; i < commentText.length; i++) {
    ucView.setUint16(8 + i * 2, commentText.charCodeAt(i), false);
  }

  // 构造最小大端 TIFF：
  // [0..7]   TIFF Header: "MM\0*" + offset to IFD0 (8)
  // [8..9]   IFD0 count = 1
  // [10..21] IFD0 entry: Tag 0x8769 (ExifIFDPointer), Type 4 (LONG), Count 1, Value = 26
  // [22..25] Next IFD offset = 0
  // [26..27] Exif SubIFD count = 1
  // [28..39] SubIFD entry: Tag 0x9286 (UserComment), Type 7 (UNDEFINED), Count = payloadLen, Offset = 44
  // [40..43] SubIFD next = 0
  // [44..]   userCommentPayload
  const tiffLen = 44 + userCommentPayload.byteLength;
  // APP1 segment length = 2 (len field) + 6 ("Exif\0\0") + tiffLen <= 65535
  const segLen = 2 + 6 + tiffLen;
  if (segLen > 0xffff) {
    // 提示词极长超出单段 64KB 上限时安全跳过，不破坏 JPEG 结构
    return jpegBytes;
  }

  const app1 = new Uint8Array(2 + segLen);
  const view = new DataView(app1.buffer);
  app1[0] = 0xff;
  app1[1] = 0xe1;
  view.setUint16(2, segLen, false);
  // "Exif\0\0"
  app1.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 4);

  const tiffBase = 10;
  // "MM" + 42 + IFD0 offset 8
  app1[tiffBase] = 0x4d;
  app1[tiffBase + 1] = 0x4d;
  view.setUint16(tiffBase + 2, 42, false);
  view.setUint32(tiffBase + 4, 8, false);

  // IFD0 (1 entry: ExifIFDPointer = 0x8769 -> offset 26)
  view.setUint16(tiffBase + 8, 1, false);
  view.setUint16(tiffBase + 10, 0x8769, false);
  view.setUint16(tiffBase + 12, 4, false);
  view.setUint32(tiffBase + 14, 1, false);
  view.setUint32(tiffBase + 18, 26, false);
  view.setUint32(tiffBase + 22, 0, false);

  // Exif SubIFD at 26 (1 entry: UserComment = 0x9286 -> offset 44)
  view.setUint16(tiffBase + 26, 1, false);
  view.setUint16(tiffBase + 28, 0x9286, false);
  view.setUint16(tiffBase + 30, 7, false);
  view.setUint32(tiffBase + 32, userCommentPayload.byteLength, false);
  view.setUint32(tiffBase + 36, 44, false);
  view.setUint32(tiffBase + 40, 0, false);

  app1.set(userCommentPayload, tiffBase + 44);

  // 若原 JPEG 在 FFD8 之后紧跟 APP0(FFE0 JFIF)，插在 APP0 之后兼容最佳；否则插在 FFD8 之后
  let insertPos = 2;
  if (jpegBytes.byteLength >= 4 && jpegBytes[2] === 0xff && jpegBytes[3] === 0xe0) {
    const app0Len = new DataView(jpegBytes.buffer, jpegBytes.byteOffset, jpegBytes.byteLength).getUint16(4, false);
    if (2 + 2 + app0Len <= jpegBytes.byteLength) {
      insertPos = 2 + 2 + app0Len;
    }
  }

  const out = new Uint8Array(jpegBytes.byteLength + app1.byteLength);
  out.set(jpegBytes.subarray(0, insertPos), 0);
  out.set(app1, insertPos);
  out.set(jpegBytes.subarray(insertPos), insertPos + app1.byteLength);
  return out;
}
