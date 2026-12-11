export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-[#f4f4f4] px-4 py-12">
      <div className="w-full max-w-md bg-white p-8">
        <p className="mb-6 text-sm font-semibold tracking-wide">unknot</p>
        {children}
      </div>
    </main>
  );
}
