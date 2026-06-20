import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Unified CRM',
  description: 'Unified CRM and Finance system',
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}
