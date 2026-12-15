import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { Env } from "../env";

export type Storage = {
  /** 크기와 형식을 서명에 넣은 올리기 주소. 다른 크기·형식의 파일은 저장소가 거절한다. */
  presignPut(key: string, contentType: string, sizeBytes: number, seconds: number): Promise<{ url: string; headers: Record<string, string> }>;
  head(key: string): Promise<{ size: number; etag: string } | null>;
  readStart(key: string, bytes: number): Promise<Uint8Array>;
  copy(from: string, to: string): Promise<{ etag: string }>;
  remove(key: string): Promise<void>;
  /** 브라우저가 열지 않고 내려받게 하는 짧은 주소. */
  presignGet(key: string, fileName: string, seconds: number): Promise<string>;
};

/** S3 호환 저장소(R2, 로컬은 MinIO). 설정이 없으면 쓰는 시점에 실패한다. */
export function createStorage(env: Env): Storage {
  let client: S3Client | undefined;
  let signingClient: S3Client | undefined;
  const bucket = () => {
    if (!env.STORAGE_BUCKET) throw new Error("STORAGE_* 환경 값이 필요합니다.");
    return env.STORAGE_BUCKET;
  };
  const s3 = (publicUrl = false) => {
    if (!env.STORAGE_ENDPOINT || !env.STORAGE_ACCESS_KEY_ID || !env.STORAGE_SECRET_ACCESS_KEY) {
      throw new Error("STORAGE_* 환경 값이 필요합니다.");
    }
    const options = {
      region: env.STORAGE_REGION,
      forcePathStyle: true,
      credentials: { accessKeyId: env.STORAGE_ACCESS_KEY_ID, secretAccessKey: env.STORAGE_SECRET_ACCESS_KEY },
    };
    if (publicUrl && env.STORAGE_PUBLIC_ENDPOINT && env.STORAGE_PUBLIC_ENDPOINT !== env.STORAGE_ENDPOINT) {
      return signingClient ??= new S3Client({ ...options, endpoint: env.STORAGE_PUBLIC_ENDPOINT });
    }
    return client ??= new S3Client({ ...options, endpoint: env.STORAGE_ENDPOINT });
  };
  const etagOf = (value?: string) => (value ?? "").replaceAll('"', "");
  return {
    async presignPut(key, contentType, sizeBytes, seconds) {
      const command = new PutObjectCommand({ Bucket: bucket(), Key: key, ContentType: contentType, ContentLength: sizeBytes });
      const url = await getSignedUrl(s3(true), command, {
        expiresIn: seconds,
        signableHeaders: new Set(["content-type", "content-length"]),
      });
      return { url, headers: { "Content-Type": contentType, "Content-Length": String(sizeBytes) } };
    },
    async head(key) {
      try {
        const result = await s3().send(new HeadObjectCommand({ Bucket: bucket(), Key: key }));
        return { size: result.ContentLength ?? 0, etag: etagOf(result.ETag) };
      } catch (error) {
        if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return null;
        throw error;
      }
    },
    async readStart(key, bytes) {
      const result = await s3().send(new GetObjectCommand({ Bucket: bucket(), Key: key, Range: `bytes=0-${bytes - 1}` }));
      return result.Body ? await result.Body.transformToByteArray() : new Uint8Array();
    },
    async copy(from, to) {
      const result = await s3().send(
        new CopyObjectCommand({ Bucket: bucket(), Key: to, CopySource: `${bucket()}/${encodeURIComponent(from)}` }),
      );
      return { etag: etagOf(result.CopyObjectResult?.ETag) };
    },
    async remove(key) {
      await s3().send(new DeleteObjectCommand({ Bucket: bucket(), Key: key }));
    },
    presignGet(key, fileName, seconds) {
      const command = new GetObjectCommand({
        Bucket: bucket(),
        Key: key,
        ResponseContentDisposition: `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        ResponseContentType: "application/octet-stream",
      });
      return getSignedUrl(s3(true), command, { expiresIn: seconds });
    },
  };
}
