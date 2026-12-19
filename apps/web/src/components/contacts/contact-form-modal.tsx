"use client";

/**
 * ContactFormModal — create + edit контакта.
 *
 * Два режима:
 *  - CREATE (contact=null): новый контакт
 *  - EDIT   (contact задан): редактирование существующего
 *
 * Два типа:
 *  - person  → имя/фамилия/отчество/должность + выбор юрлица
 *  - company → название/ИНН/КПП/ОГРН + опциональное создание сотрудника
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { UserPlus, Loader2, ChevronDown, ChevronUp, AlertTriangle, Trash2 } from "lucide-react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ContextHelp } from "@/components/learning/context-help"
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { contactsApi, ApiClientError } from "@/lib/api/contacts";
import type { ContactCreateInput, ContactData } from "@/lib/api/types";
import { EntitySearchSelect } from "@/components/ui/entity-search-select";

// ── Inline validators (избегаем импорта из lib/validation — Turbopack) ──
const NAME_RE = /^[\p{L}\s\-.\u0301']+$/u
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PHONE_CLEAN_RE = /^\+?\d{7,15}$/

function validateFormFields(fields: {
  firstName?: string | null; lastName?: string | null; middleName?: string | null
  companyName?: string | null; position?: string | null
  email?: string | null; phone?: string | null
  inn?: string | null; kpp?: string | null; ogrn?: string | null
  bankAccount?: string | null; bankName?: string | null
  bankBik?: string | null; bankCorrAccount?: string | null
}): string | null {
  if (fields.firstName && !NAME_RE.test(fields.firstName)) return 'Имя должно содержать только буквы, пробелы и дефисы.'
  if (fields.lastName && !NAME_RE.test(fields.lastName)) return 'Фамилия должна содержать только буквы, пробелы и дефисы.'
  if (fields.middleName && !NAME_RE.test(fields.middleName)) return 'Отчество должно содержать только буквы, пробелы и дефисы.'
  if (fields.companyName && !/^[\p{L}\d\s\-.,'"«»№&/\\()]+$/u.test(fields.companyName)) return 'Название компании содержит недопустимые символы.'
  if (fields.position && !/^[\p{L}\s\-./]+$/u.test(fields.position)) return 'Должность должна содержать только буквы, пробелы и дефисы.'
  if (fields.email && !EMAIL_RE.test(fields.email)) return 'Неверный формат email.'
  if (fields.phone) {
    const cleaned = fields.phone.replace(/[\s\-()]/g, '')
    if (!PHONE_CLEAN_RE.test(cleaned)) return 'Телефон должен содержать 7–15 цифр.'
  }
  if (fields.inn && !/^\d{10,12}$/.test(fields.inn)) return 'ИНН должен содержать 10 или 12 цифр.'
  if (fields.kpp && !/^\d{9}$/.test(fields.kpp)) return 'КПП должен содержать 9 цифр.'
  if (fields.ogrn && !/^\d{13}$/.test(fields.ogrn)) return 'ОГРН должен содержать 13 цифр.'
  if (fields.bankBik && !/^\d{9}$/.test(fields.bankBik)) return 'БИК должен содержать 9 цифр.'
  if (fields.bankAccount && !/^\d{20}$/.test(fields.bankAccount)) return 'Расчётный счёт должен содержать 20 цифр.'
  if (fields.bankCorrAccount && !/^\d{20}$/.test(fields.bankCorrAccount)) return 'Корр. счёт должен содержать 20 цифр.'
  return null
}

interface ContactFormModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Существующий контакт для редактирования. null = режим CREATE. */
  contact?: ContactData | null;
  /** Предзаполненный companyId (например, при создании сотрудника из карточки юрлица). */
  defaultCompanyId?: string | null;
  /** Тип по умолчанию в CREATE-режиме (по умолчанию "person"). */
  defaultType?: ContactType;
  /** Скрыть переключатель типа в CREATE-режиме (тип фиксируется defaultType). */
  hideTypeSwitch?: boolean;
  /** Вызывается после успешного создания/обновления с сохранённым контактом. */
  onSuccess?: (contact: ContactData) => void;
}

type ContactType = "person" | "company";

/** Контактное лицо, выбранное для привязки к создаваемой организации. */
type PendingContactPerson = {
  /** Локальный ключ элемента списка. */
  key: string;
  /** ID существующего или только что созданного контакта. */
  contactId: string;
  name: string;
  phone?: string | null;
  position?: string | null;
  /** true — создано во вложенном диалоге в рамках этой формы. */
  isNew: boolean;
};

export function ContactFormModal({
  open,
  onOpenChange,
  contact,
  defaultCompanyId,
  defaultType,
  hideTypeSwitch,
  onSuccess,
}: ContactFormModalProps) {
  const isEditing = !!contact;

  const [type, setType] = useState<ContactType>("person");
  // Person fields
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [middleName, setMiddleName] = useState("");
  const [position, setPosition] = useState("");
  const [companyId, setCompanyId] = useState<string | null>(null);
  // Company fields
  const [companyName, setCompanyName] = useState("");
  const [inn, setInn] = useState("");
  const [kpp, setKpp] = useState("");
  const [ogrn, setOgrn] = useState("");
  const [bankAccount, setBankAccount] = useState("");
  const [bankName, setBankName] = useState("");
  const [bankBik, setBankBik] = useState("");
  const [bankCorrAccount, setBankCorrAccount] = useState("");
  // Common fields
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [notes, setNotes] = useState("");

  // Passport fields (person only)
  const [showPassport, setShowPassport] = useState(false);
  const [passportSeries, setPassportSeries] = useState("");
  const [passportNumber, setPassportNumber] = useState("");
  const [passportIssuedBy, setPassportIssuedBy] = useState("");
  const [passportIssuedAt, setPassportIssuedAt] = useState("");
  const [passportCode, setPassportCode] = useState("");
  const [registrationAddress, setRegistrationAddress] = useState("");

  // Контактные лица (only for company CREATE mode) — можно несколько.
  const [contactPersons, setContactPersons] = useState<PendingContactPerson[]>([]);
  // Значение пикера существующих контактных лиц (сбрасывается после выбора).
  const [personPickerValue, setPersonPickerValue] = useState<string | null>(null);
  // Вложенный диалог создания физлица (тот же, что и обычное создание физлица).
  const [createPersonOpen, setCreatePersonOpen] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [duplicates, setDuplicates] = useState<ContactData[]>([]);

  // ── Reset / populate form ──
  useEffect(() => {
    if (!open) return;

    if (contact) {
      // EDIT mode — fill from contact
      setType((contact.type as ContactType) || "person");
      setFirstName(contact.firstName || "");
      setLastName(contact.lastName || "");
      setMiddleName(contact.middleName || "");
      setPosition(contact.position || "");
      setCompanyId((contact as any).companyId || null);
      setCompanyName(contact.companyName || "");
      setInn(contact.inn || "");
      setKpp(contact.kpp || "");
      setOgrn(contact.ogrn || "");
      setPhone(contact.phone || "");
      setEmail(contact.email || "");
      setNotes(contact.notes || "");
      const c = contact as any;
      setPassportSeries(c.passportSeries || "");
      setPassportNumber(c.passportNumber || "");
      setPassportIssuedBy(c.passportIssuedBy || "");
      setPassportIssuedAt(c.passportIssuedAt ? String(c.passportIssuedAt).slice(0, 10) : "");
      setPassportCode(c.passportCode || "");
      setRegistrationAddress(c.registrationAddress || "");
      setBankAccount(c.bankAccount || "");
      setBankName(c.bankName || "");
      setBankBik(c.bankBik || "");
      setBankCorrAccount(c.bankCorrAccount || "");
      setShowPassport(!!(c.passportSeries || c.passportNumber || c.passportIssuedBy));
      setContactPersons([]);
      setPersonPickerValue(null);
      setCreatePersonOpen(false);
    } else {
      // CREATE mode — reset
      setType(defaultType ?? "person");
      setFirstName("");
      setLastName("");
      setMiddleName("");
      setPosition("");
      setCompanyId(defaultCompanyId ?? null);
      setCompanyName("");
      setInn("");
      setKpp("");
      setOgrn("");
      setBankAccount("");
      setBankName("");
      setBankBik("");
      setBankCorrAccount("");
      setPhone("");
      setEmail("");
      setNotes("");
      setPassportSeries("");
      setPassportNumber("");
      setPassportIssuedBy("");
      setPassportIssuedAt("");
      setPassportCode("");
      setRegistrationAddress("");
      setShowPassport(false);
      setContactPersons([]);
      setPersonPickerValue(null);
      setCreatePersonOpen(false);
    }
    setError(null);
  }, [open, contact, defaultCompanyId, defaultType]);

  // ── Контактные лица: добавить/убрать ──
  const addContactPerson = (person: PendingContactPerson) => {
    setContactPersons((prev) =>
      prev.some((p) => p.contactId === person.contactId) ? prev : [...prev, person]
    );
    setPersonPickerValue(null);
  };

  const removeContactPerson = (key: string) => {
    setContactPersons((prev) => prev.filter((p) => p.key !== key));
  };

  // ── Поиск дублей по телефону/ИНН (debounced) ──
  useEffect(() => {
    const value = (type === "person" ? phone : inn).trim()
    if (!value || value.length < 5) {
      setDuplicates([])
      return
    }
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/contacts?search=${encodeURIComponent(value)}`)
        if (res.ok) {
          const json = await res.json()
          const list = (json.data ?? []) as ContactData[]
          setDuplicates(list.filter((c) => c.id !== contact?.id))
        }
      } catch {
        /* ignore */
      }
    }, 400)
    return () => clearTimeout(t)
  }, [type, phone, inn, contact?.id])

  // ── Submit ──
  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    // Client-side validation
    if (type === "person" && !firstName.trim()) {
      setError("Укажите имя для физлица.");
      return;
    }
    if (type === "company" && !companyName.trim()) {
      setError("Укажите название компании.");
      return;
    }
    if (!phone.trim()) {
      setError("Укажите телефон — он обязателен для всех контактов.");
      return;
    }

    // Валидация всех полей
    const fieldError = validateFormFields({
      firstName: type === "person" ? firstName : null,
      lastName,
      middleName,
      companyName: type === "company" ? companyName : null,
      position: type === "person" ? position : null,
      email,
      phone,
      inn: type === "company" ? inn : null,
      kpp: type === "company" ? kpp : null,
      ogrn: type === "company" ? ogrn : null,
      bankAccount: type === "company" ? bankAccount : null,
      bankName: type === "company" ? bankName : null,
      bankBik: type === "company" ? bankBik : null,
      bankCorrAccount: type === "company" ? bankCorrAccount : null,
    })
    if (fieldError) {
      setError(fieldError)
      return
    }

    const payload: ContactCreateInput = {
      type,
      phone: phone.trim() || null as any,
      email: email.trim() || null,
      notes: notes.trim() || null,
      companyId: type === "person" ? (companyId || null) : null,
    };

    if (type === "person") {
      payload.firstName = firstName.trim();
      payload.lastName = lastName.trim() || null;
      payload.middleName = middleName.trim() || null;
      payload.position = position.trim() || null;
      payload.passportSeries = passportSeries.trim() || null;
      payload.passportNumber = passportNumber.trim() || null;
      payload.passportIssuedBy = passportIssuedBy.trim() || null;
      payload.passportIssuedAt = passportIssuedAt || null;
      payload.passportCode = passportCode.trim() || null;
      payload.registrationAddress = registrationAddress.trim() || null;
    } else {
      payload.companyName = companyName.trim();
      payload.inn = inn.trim() || null;
      payload.kpp = kpp.trim() || null;
      payload.ogrn = ogrn.trim() || null;
      payload.bankAccount = bankAccount.trim() || null;
      payload.bankName = bankName.trim() || null;
      payload.bankBik = bankBik.trim() || null;
      payload.bankCorrAccount = bankCorrAccount.trim() || null;
    }

    setSubmitting(true);
    try {
      let saved: ContactData;
      if (isEditing && contact) {
        const res = await contactsApi.updateContact(contact.id, payload as any);
        saved = res.data;
      } else {
        const res = await contactsApi.createContact(payload);

        // Привязываем выбранные/созданные контактные лица к новой организации
        // (для существующих — смена companyId, для созданных во вложенном диалоге —
        // установка companyId).
        if (type === "company" && contactPersons.length > 0) {
          await Promise.allSettled(
            contactPersons.map((p) =>
              contactsApi.updateContact(p.contactId, { companyId: res.data.id })
            )
          );
        }
        saved = res.data;
      }

      onSuccess?.(saved);
      onOpenChange(false);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Не удалось сохранить контакт. Попробуйте снова."
      );
    } finally {
      setSubmitting(false);
    }
  }

  // ── Render ──
  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <UserPlus className="size-4" />
            {isEditing ? "Редактировать контакт" : "Новый контакт"}
          </DialogTitle>
          <div className="self-start"><ContextHelp contextPath="/crm/contacts" /></div>
          <DialogDescription>
            {isEditing
              ? "Измените данные контакта."
              : "Создайте физическое или юридическое лицо."}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Type switch — only in CREATE mode (hidden when type is locked) */}
          {!isEditing && !hideTypeSwitch && (
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
              {(["person", "company"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setType(t)}
                  className={cn(
                    "rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                    type === t
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {t === "person" ? "Физлицо" : "Юрлицо"}
                </button>
              ))}
            </div>
          )}

          {/* Type-specific fields */}
          {type === "person" ? (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <Field label="Имя" required>
                  <Input value={firstName} onChange={(e) => setFirstName(e.target.value)} placeholder="Иван" autoFocus />
                </Field>
                <Field label="Фамилия">
                  <Input value={lastName} onChange={(e) => setLastName(e.target.value)} placeholder="Иванов" />
                </Field>
                <Field label="Отчество">
                  <Input value={middleName} onChange={(e) => setMiddleName(e.target.value)} placeholder="Иванович" />
                </Field>
                <Field label="Должность">
                  <Input value={position} onChange={(e) => setPosition(e.target.value)} placeholder="Менеджер" />
                </Field>
              </div>
              {/* Company link */}
              <Field label="Организация">
                <EntitySearchSelect
                  type="contact"
                  contactType="company"
                  value={companyId}
                  onValueChange={(v) => setCompanyId(v)}
                  placeholder="Без организации"
                />
              </Field>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <Field label="Название" required className="col-span-2">
                  <Input value={companyName} onChange={(e) => setCompanyName(e.target.value)} placeholder="ООО «Ромашка»" autoFocus />
                </Field>
                <Field label="ИНН">
                  <Input value={inn} onChange={(e) => setInn(e.target.value)} placeholder="7701234567" />
                </Field>
                <Field label="КПП">
                  <Input value={kpp} onChange={(e) => setKpp(e.target.value)} placeholder="770101001" />
                </Field>
                <Field label="ОГРН" className="col-span-2">
                  <Input value={ogrn} onChange={(e) => setOgrn(e.target.value)} placeholder="1027700132195" />
                </Field>
                <Field label="Банковские реквизиты" className="col-span-2">
                  <div className="grid grid-cols-2 gap-3">
                    <Input value={bankAccount} onChange={(e) => setBankAccount(e.target.value)} placeholder="Расчётный счёт" />
                    <Input value={bankName} onChange={(e) => setBankName(e.target.value)} placeholder="Банк" />
                    <Input value={bankBik} onChange={(e) => setBankBik(e.target.value)} placeholder="БИК" />
                    <Input value={bankCorrAccount} onChange={(e) => setBankCorrAccount(e.target.value)} placeholder="Корр. счёт" />
                  </div>
                </Field>
              </div>
              {/* Контактные лица — only for CREATE company mode */}
              {!isEditing && (
                <div className="border rounded-lg p-3 space-y-3">
                  <Label className="text-sm font-medium">Контактные лица</Label>

                  {contactPersons.length === 0 && (
                    <p className="text-xs text-muted-foreground">
                      Необязательно. Можно выбрать существующее контактное лицо или создать новое —
                      можно добавить несколько.
                    </p>
                  )}

                  {contactPersons.length > 0 && (
                    <ul className="space-y-1.5">
                      {contactPersons.map((p) => (
                        <li
                          key={p.key}
                          className="flex items-center gap-2 rounded-md border bg-muted/30 px-2.5 py-1.5"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-sm font-medium">
                              {p.name}
                              {p.position && (
                                <span className="text-muted-foreground"> · {p.position}</span>
                              )}
                            </div>
                            {p.phone && (
                              <div className="truncate text-xs text-muted-foreground">{p.phone}</div>
                            )}
                          </div>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            className="shrink-0 text-destructive hover:text-destructive"
                            onClick={() => removeContactPerson(p.key)}
                            aria-label={`Убрать ${p.name}`}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}

                  <div className="space-y-2">
                    {/* key — перемонтирует пикер после каждого добавления, очищая ввод */}
                    <EntitySearchSelect
                      key={contactPersons.length}
                      type="contact"
                      contactType="person"
                      value={personPickerValue}
                      onValueChange={(v, opt) => {
                        if (v && opt) {
                          addContactPerson({
                            key: `existing-${v}`,
                            contactId: v,
                            name: opt.label,
                            phone: opt.sublabel ?? null,
                            position: null,
                            isNew: false,
                          });
                        }
                      }}
                      placeholder="Выбрать из существующих контактов…"
                      emptyState={
                        <button
                          type="button"
                          onClick={() => setCreatePersonOpen(true)}
                          className="flex w-full items-center justify-center gap-1.5 rounded-md px-3 py-2 text-sm font-medium text-primary hover:bg-accent"
                        >
                          <UserPlus className="size-3.5" />
                          Ничего не найдено — создать физлицо
                        </button>
                      }
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="w-full"
                      onClick={() => setCreatePersonOpen(true)}
                    >
                      <UserPlus className="size-3.5" />
                      <span className="ml-1.5">Создать новое физлицо</span>
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Common contact fields */}
          <div className="grid grid-cols-2 gap-3">
            <Field label="Телефон" required={!isEditing || type === "company"}>
              <Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+7 999 123-45-67" type="tel" />
            </Field>
            <Field label="Email">
              <Input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="ivan@example.com" type="email" />
            </Field>
          </div>

          {duplicates.length > 0 && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800">
              <div className="flex items-center gap-1.5 font-medium">
                <AlertTriangle className="size-3.5" />
                Возможные дубликаты ({duplicates.length}):
              </div>
              <ul className="mt-1 space-y-0.5">
                {duplicates.map((d) => (
                  <li key={d.id}>
                    <Link href={`/crm/contacts/${d.id}`} className="hover:underline" target="_blank">
                      {d.companyName || [d.lastName, d.firstName].filter(Boolean).join(" ") || d.phone || d.email}
                      {d.phone ? ` · ${d.phone}` : ""}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Passport fields — person only, collapsible */}
          {type === "person" && (
            <div className="border rounded-lg">
              <button
                type="button"
                onClick={() => setShowPassport(!showPassport)}
                className="flex w-full items-center justify-between px-3 py-2 text-sm font-medium hover:bg-muted/50 transition-colors"
              >
                <span>Паспортные данные</span>
                {showPassport ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
              </button>
              {showPassport && (
                <div className="grid grid-cols-2 gap-3 px-3 pb-3">
                  <Field label="Серия">
                    <Input value={passportSeries} onChange={(e) => setPassportSeries(e.target.value)} placeholder="0000" />
                  </Field>
                  <Field label="Номер">
                    <Input value={passportNumber} onChange={(e) => setPassportNumber(e.target.value)} placeholder="000000" />
                  </Field>
                  <Field label="Кем выдан" className="col-span-2">
                    <Input value={passportIssuedBy} onChange={(e) => setPassportIssuedBy(e.target.value)} placeholder="Отделом УФМС России по…" />
                  </Field>
                  <Field label="Дата выдачи">
                    <Input value={passportIssuedAt} onChange={(e) => setPassportIssuedAt(e.target.value)} type="date" />
                  </Field>
                  <Field label="Код подразделения">
                    <Input value={passportCode} onChange={(e) => setPassportCode(e.target.value)} placeholder="000-000" />
                  </Field>
                  <Field label="Адрес регистрации" className="col-span-2">
                    <Input value={registrationAddress} onChange={(e) => setRegistrationAddress(e.target.value)} placeholder="г. Москва, ул.…" />
                  </Field>
                </div>
              )}
            </div>
          )}

          <Field label="Заметки">
            <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Доп. информация" />
          </Field>

          {error && (
            <p className="text-sm text-destructive">{error}</p>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              Отмена
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting && <Loader2 className="size-4 animate-spin" />}
              {submitting
                ? "Сохранение…"
                : isEditing
                ? "Сохранить"
                : "Создать контакт"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>

      {/* Вложенный диалог создания физлица — тот же, что при обычном создании физлица.
          Открывается из блока «Контактные лица» при создании организации.
          Монтируется только по необходимости — иначе компонент рендерил бы сам себя
          бесконечно (рекурсия в дереве рендера). */}
      {createPersonOpen && (
        <ContactFormModal
          open={createPersonOpen}
          onOpenChange={setCreatePersonOpen}
          defaultType="person"
          hideTypeSwitch
          onSuccess={(created) => {
            addContactPerson({
              key: `new-${created.id}`,
              contactId: created.id,
              name:
                [created.lastName, created.firstName].filter(Boolean).join(" ") ||
                created.phone ||
                "Без имени",
              phone: created.phone ?? null,
              position: created.position ?? null,
              isNew: true,
            });
          }}
        />
      )}
    </>
  );
}

/** Small labelled-field helper to keep the form layout tidy. */
function Field({
  label,
  required,
  className,
  children,
}: {
  label: string;
  required?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("grid gap-1.5", className)}>
      <Label>
        {label}
        {required && <span className="text-destructive"> *</span>}
      </Label>
      {children}
    </div>
  );
}
