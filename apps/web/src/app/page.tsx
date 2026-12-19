import type { Metadata } from "next"
import Link from "next/link"
import { redirect } from "next/navigation"
import { getSession } from "@/lib/auth/session"
import "./landing.css"

export const metadata: Metadata = {
  title: "CRM «ПРО Мебель» — система управления производством мебели",
  description:
    "Внутренняя CRM компании «ПРО Мебель»: клиенты и сделки, договоры, проекты, спецификация, закупки, производство, монтаж, задачи и финансы.",
}

const FEATURES = [
  {
    title: "Клиенты и продажи",
    text: "Контакты, лиды, сделки, воронка стадий, коммерческие предложения, договоры и файлы сделки в одном месте.",
  },
  {
    title: "Проекты и производство",
    text: "Ведение заказа от договора до сдачи: этапы, спецификация, производственные наряды, монтаж, акт и гарантия.",
  },
  {
    title: "Задачи и календарь",
    text: "Задачи с длительностью и напоминаниями, контроль сроков и необязательная синхронизация с личным Google Календарём.",
  },
  {
    title: "Закупки и склад",
    text: "Заявки поставщикам, счета, поставки, остатки склада и резервы материалов по проектам.",
  },
  {
    title: "Финансы и учёт",
    text: "Платежи, банковские выписки, категории расходов, план/факт, ДДС и отчёт о прибыли.",
  },
  {
    title: "Аналитика и контроль",
    text: "Воронка продаж, маржа, закупки и показатели команды — данные для управленческих решений.",
  },
] as const

export default async function HomePage() {
  if (await getSession()) redirect("/deals")

  return (
    <main className="landing">
      <div className="landing-wrap">
        <header className="landing-header">
          <Link href="/" className="landing-brand" aria-label="ПРО Мебель — главная">
            <img src="/signature/brand.webp" alt="" width={36} height={36} />
            <span>
              ПРО МЕБЕЛЬ
              <small>система управления</small>
            </span>
          </Link>
          <Link href="/login" className="landing-top-link">
            Войти в CRM
          </Link>
        </header>

        <section className="landing-hero">
          <p className="landing-kicker">ВНУТРЕННЯЯ CRM ПРОИЗВОДСТВА МЕБЕЛИ</p>
          <h1>От первого обращения клиента до монтажа и гарантии</h1>
          <p className="landing-lead">
            CRM «ПРО Мебель» — единое рабочее пространство компании: продажи, договоры,
            проекты, спецификация, закупки, производство, монтаж, задачи и финансы.
            Доступ предоставляется сотрудникам компании.
          </p>
          <div className="landing-actions">
            <Link href="/login" className="landing-button">
              Вход для сотрудников
            </Link>
            <Link href="/privacy" className="landing-text-link">
              Политика конфиденциальности
            </Link>
          </div>
        </section>

        <section aria-labelledby="landing-features-title">
          <div className="landing-section-heading">
            <p className="landing-kicker">ВОЗМОЖНОСТИ</p>
            <h2 id="landing-features-title">Что решает CRM</h2>
          </div>
          <div className="landing-grid">
            {FEATURES.map((feature) => (
              <article key={feature.title} className="landing-card">
                <h3>{feature.title}</h3>
                <p>{feature.text}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="landing-callout" aria-labelledby="landing-calendar-title">
          <div>
            <p className="landing-kicker">ЗАДАЧИ И GOOGLE КАЛЕНДАРЬ</p>
            <h2 id="landing-calendar-title">Планы — в календаре, напоминания — вовремя</h2>
          </div>
          <p>
            Для задач можно указать время начала, продолжительность и несколько напоминаний.
            Сотрудник может добровольно подключить свой Google Календарь: задачи попадут в
            него как события, а CRM предупредит о занятости времени при планировании.
            Подробнее об обработке данных — в{" "}
            <Link href="/privacy">Политике конфиденциальности</Link>.
          </p>
        </section>

        <footer className="landing-footer">
          <span>© ООО «ПРО Мебель»</span>
          <span className="landing-footer-links">
            <a href="https://promebel.su">promebel.su</a>
            <Link href="/privacy">Политика конфиденциальности</Link>
            <Link href="/login">Вход</Link>
          </span>
        </footer>
      </div>
    </main>
  )
}
