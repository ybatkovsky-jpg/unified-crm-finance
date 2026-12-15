import type { Metadata } from "next"
import "./globals.css"
import { ThemeProvider } from "@/components/layout/theme-provider"

// Все страницы приложения рендерятся на лету (данные из БД/API).
// Статическая генерация на сборке приводит к OOM dev/prod сборки (Next 16),
// поэтому корневой layout принудительно динамический.
export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "ПРО Мебель — система управления",
  description: "Единая система управления производством мебели",
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="ru" suppressHydrationWarning>
      <body className="antialiased">
        <ThemeProvider
          attribute="class"
          defaultTheme="system"
          enableSystem
          disableTransitionOnChange
        >
          {children}
        </ThemeProvider>
      </body>
    </html>
  )
}
