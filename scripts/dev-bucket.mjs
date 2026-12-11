// 로컬 저장소에 버킷을 만들고, 브라우저가 서명 주소로 바로 올릴 수 있게 CORS 를 연다. 개발 전용.
// 사용: node --env-file=.env scripts/dev-bucket.mjs
import { CreateBucketCommand, HeadBucketCommand, PutBucketCorsCommand, S3Client } from "@aws-sdk/client-s3";

const { STORAGE_ENDPOINT, STORAGE_BUCKET, STORAGE_ACCESS_KEY_ID, STORAGE_SECRET_ACCESS_KEY, STORAGE_REGION, APP_URL } = process.env;
if (!STORAGE_ENDPOINT || !STORAGE_BUCKET) {
  console.error("STORAGE_ENDPOINT, STORAGE_BUCKET 이 필요합니다(.env).");
  process.exit(1);
}
const s3 = new S3Client({
  endpoint: STORAGE_ENDPOINT,
  region: STORAGE_REGION || "us-east-1",
  forcePathStyle: true,
  credentials: { accessKeyId: STORAGE_ACCESS_KEY_ID, secretAccessKey: STORAGE_SECRET_ACCESS_KEY },
});
for (let attempt = 1; ; attempt += 1) {
  try {
    await s3.send(new HeadBucketCommand({ Bucket: STORAGE_BUCKET }));
    break;
  } catch (error) {
    if (error.$metadata?.httpStatusCode === 404) {
      await s3.send(new CreateBucketCommand({ Bucket: STORAGE_BUCKET }));
      break;
    }
    // 저장소가 아직 뜨는 중이면 기다린다.
    if (attempt >= 30) throw error;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}
try {
  await s3.send(
    new PutBucketCorsCommand({
      Bucket: STORAGE_BUCKET,
      CORSConfiguration: {
        CORSRules: [{ AllowedOrigins: [new URL(APP_URL || "http://localhost:3000").origin], AllowedMethods: ["PUT", "GET"], AllowedHeaders: ["*"], MaxAgeSeconds: 600 }],
      },
    }),
  );
} catch (error) {
  console.warn(`CORS 설정을 넣지 못했습니다(${error.name}). 저장소 기본값을 씁니다.`);
}
console.log(`버킷 ${STORAGE_BUCKET} 준비 끝`);
