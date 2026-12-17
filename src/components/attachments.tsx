"use client";

import { FileUploaderDropContainer, FileUploaderItem } from "@carbon/react";
import { useState } from "react";
import { api, ApiFailure } from "@/lib/api";

export type UploadLimits = { maxAttachments: number; maxFileBytes: number; contentTypes: string[] };
export type UploadedFile = { uploadId: string; claim?: string };
export type Issued = { uploadId: string; uploadUrl: string; headers: Record<string, string>; claim?: string };
type FileRow = { key: string; name: string; state: "uploading" | "done" | "failed"; error?: string; uploaded?: UploadedFile };
export type AttachmentView = { id: string; fileName: string; sizeBytes: number };

/** 로그인한 사람의 업로드 발급. 공개 양식은 자기 발급 함수를 넘긴다. */
export const issueUpload = (file: { fileName: string; contentType: string; sizeBytes: number }) => api<Issued>("POST", "/uploads", { body: file });

/**
 * 첨부 올리기. 받은 서명 주소로 브라우저가 바로 올리고, 저장할 때는 uploadId 만 보낸다.
 * 접수 양식, 답변, 메모가 같은 흐름을 쓴다.
 */
export function useUploads(limits: UploadLimits, issue: (file: { fileName: string; contentType: string; sizeBytes: number }) => Promise<Issued> = issueUpload) {
  const [files, setFiles] = useState<FileRow[]>([]);

  async function add(list: File[]) {
    let count = files.length;
    for (const file of list) {
      const key = `${file.name}-${file.size}-${Math.random()}`;
      if (count >= limits.maxAttachments) break;
      count++;
      const problem =
        file.size > limits.maxFileBytes
          ? `파일당 ${limits.maxFileBytes / 1024 / 1024}MB까지 올릴 수 있습니다.`
          : !limits.contentTypes.includes(file.type)
            ? "올릴 수 없는 형식입니다. 이미지, PDF, 텍스트, CSV만 받습니다."
            : null;
      if (problem) {
        setFiles((rows) => [...rows, { key, name: file.name, state: "failed", error: problem }]);
        continue;
      }
      setFiles((rows) => [...rows, { key, name: file.name, state: "uploading" }]);
      try {
        const issued = await issue({ fileName: file.name, contentType: file.type, sizeBytes: file.size });
        // 크기 머리글은 브라우저가 붙인다. 직접 넣을 수 없다.
        const headers = Object.fromEntries(Object.entries(issued.headers).filter(([name]) => name.toLowerCase() !== "content-length"));
        const put = await fetch(issued.uploadUrl, { method: "PUT", headers, body: file });
        if (!put.ok) throw new Error("upload");
        setFiles((rows) => rows.map((row) => (row.key === key ? { ...row, state: "done", uploaded: { uploadId: issued.uploadId, claim: issued.claim } } : row)));
      } catch (error) {
        setFiles((rows) => rows.map((row) => (row.key === key ? { ...row, state: "failed", error: error instanceof ApiFailure ? error.message : "올리지 못했습니다. 다시 시도해 주세요." } : row)));
      }
    }
  }

  return {
    files,
    busy: files.some((file) => file.state === "uploading"),
    uploaded: files.flatMap((file) => (file.uploaded ? [file.uploaded] : [])),
    add,
    remove: (key: string) => setFiles((rows) => rows.filter((row) => row.key !== key)),
    clear: () => setFiles([]),
  };
}

/** 파일 고르기 칸과 올린 파일 목록. */
export function AttachmentPicker({ uploads, limits, label = "첨부 (선택)" }: { uploads: ReturnType<typeof useUploads>; limits: UploadLimits; label?: string }) {
  return (
    <div>
      <p className="cds--label">{label}</p>
      <p className="cds--label-description">
        파일 {limits.maxAttachments}개, 각 {limits.maxFileBytes / 1024 / 1024}MB까지. 이미지, PDF, 텍스트, CSV.
      </p>
      <FileUploaderDropContainer
        labelText="파일을 끌어 놓거나 눌러서 고르세요"
        accept={limits.contentTypes}
        multiple
        disabled={uploads.files.length >= limits.maxAttachments}
        onAddFiles={(_event, { addedFiles }) => void uploads.add(addedFiles)}
      />
      {uploads.files.map((file) => (
        <FileUploaderItem
          key={file.key}
          uuid={file.key}
          name={file.name}
          status={file.state === "uploading" ? "uploading" : "edit"}
          invalid={file.state === "failed"}
          errorSubject={file.error}
          iconDescription="지우기"
          onDelete={() => uploads.remove(file.key)}
        />
      ))}
    </div>
  );
}

export const fileSize = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(bytes / 1024))}KB`);

/** 첨부 내려받기 링크. 서버가 권한을 확인하고 짧은 주소로 보낸다. */
export function AttachmentLinks({ files }: { files: AttachmentView[] }) {
  if (!files.length) return null;
  return (
    <ul className="mt-2 text-sm">
      {files.map((file) => (
        <li key={file.id} className="py-0.5">
          <a className="cds--link" href={`/api/v1/attachments/${file.id}`}>
            {file.fileName}
          </a>{" "}
          <span className="text-(--cds-text-helper)">{fileSize(file.sizeBytes)}</span>
        </li>
      ))}
    </ul>
  );
}
