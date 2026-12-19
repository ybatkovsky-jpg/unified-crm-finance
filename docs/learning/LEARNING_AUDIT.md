# LMS-01. Инвентаризация

База: main / origin/main `2faa9c1f920e6cc30dc96208d944165d88475ce5`. Ветка feature/crm-learning-center.

| Объект | Количество |
|---|---:|
| Страницы | 54 |
| API-файлы | 159 |
| HTTP-операции | 260 |
| Точки действия (кандидаты) | 267 |
| Prisma-модели | 69 |
| Файлы unit-тестов | 74 |
| Роли | 8 |

## Источники и расхождения

- Ветка содержит актуальные `docs/CRM_ENGINEERING_API_INVENTORY.md`, `docs/CRM_UAT_REPORT.md`, `docs/CRM_RELEASE_GATES_PLAN.md` и .planning. Исторический UAT за 5ee2f29 не переносится на новый SHA.
- .gsd/integration/PRODUCT-SPEC.md отсутствует в отслеживаемых файлах; есть HANDOFF и .planning/REQUIREMENTS.md.
- Контакты, сделки, КП, договоры, заказы, спецификации, закупки, счета, склад, резервы, получение, производство, доставка, монтаж, акт, платежи, бонусы, отчёты, задачи, оргструктура, календарь и пользователи имеют код.
- КП имеет маршрут /offers/[id] вне явного pathToSection; требуется проверка объектной авторизации и видимости.
- Календарь имеет отдельную модель GoogleCalendarConnection, внешние вызовы запрещены в учебной среде.
- Гарантия: есть пакет документов и генератор талона; самостоятельный сценарий сервисного обращения требует проверки.
- Отдельная система LMS в исходном коде отсутствует (MISSING).
- Точки кнопок в дочерних компонентах, переходы и реальные действия необходимо сопоставить с API и UAT.

Модели: ApprovalRequest, AuditLog, BOM, BOMItem, Budget, CashFlowPayment, Category, Comment, Contact, Contract, ContractSigner, ContractTemplate, ContractVersion, Counterparty, Deal, DealContact, DealHistory, DealStage, CommercialOffer, Delivery, EmailLog, FileEntity, DealAttachment, Interaction, Invoice, InvoiceItem, LeadSource, Notification, Pipeline, Project, AcceptanceAct, DesignerBonus, ProjectMember, ProjectStage, Production, ProductionMail, ProductionMailAttachment, ProductionStage, Installation, InstallationWorker, ChangeOrder, PurchaseRequest, PurchaseRequestItem, RefreshToken, Role, Setting, Task, TaskCalendarEvent, GoogleCalendarConnection, Department, OrgFunction, FunctionAssignment, TaskTemplate, Transaction, ProjectPayment, User, UserRole, WarehouseItem, WarehouseTransaction, BankStatement, BankTransaction, TransactionMatchingAudit, UnresolvedTransaction, FailedTask, ProjectStatusHistory, PeriodClose, OrderNumberSequence, DealNumberSequence, WarehouseReservation.

## Оценка

Количество HTTP-операций и страниц — нижний технический ориентир, не итоговое количество инструкций. Три очереди: сначала сквозной MVP, затем покрытие всех операций/регламентов и ролей, затем практическая среда и мониторинг актуальности. Браузерная проверка каждого действия, независимое ревью и наполнение являются самостоятельными работами.
