import Image from "next/image";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-[#f4f4f4] px-4 py-12">
      <div className="w-full max-w-md bg-white p-8">
        <Image src="/unknot-logo.png" alt="unknot" width={144} height={48} className="mb-4" loading="eager" />
        {children}
      </div>
    </main>
  );
}
