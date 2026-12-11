import { requireViewer } from "@/server/page-auth";
import { FaqArticle } from "../faq";

/** 고객 포털 FAQ 문서 하나 */
export default async function FaqArticlePage({ params }: { params: Promise<{ slug: string }> }) {
  await requireViewer();
  const { slug } = await params;
  return <FaqArticle slug={slug} />;
}
