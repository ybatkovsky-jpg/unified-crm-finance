# Матрица доступа

Источник: `apps/web/src/lib/auth/roles.ts`, `permissions.ts`, `proxy.ts`, `components/layout/nav-config.ts`. Объединение ролей даёт объединение разделов; объектные ограничения проверяются в API.

| Раздел | Роли с доступом |
|---|---|
| crm | admin, director, manager_designer |
| deals | admin, director, manager_designer |
| contracts | admin, director, manager_designer |
| projects | admin, director, manager_designer, technologist, supply, installer |
| tasks | все роли |
| org | все роли |
| procurement | admin, director, manager_designer, technologist, supply, accountant, storekeeper |
| finance | admin, director, manager_designer, supply, accountant |
| accounting | admin, director, accountant |
| analytics | все, с дополнительными ограничениями |
| settings | admin, director |
| calendar | все роли |

- Только admin/director управляют пользователями.
- Проводить фактические финансовые операции могут admin/director/accountant.
- Менеджер-дизайнер и монтажник имеют ограниченную видимость проектов; кладовщик не имеет раздела проектов.
- Отдельных ролей замерщика, логиста, начальника производства и финансиста в RoleCode нет.
- Роль руководителя функции представлена FunctionAssignment, требует отдельного правила доступа к LMS.
- Организационная модель единой компании; организация-арендатор отсутствует в User.
