# G4 adapted — история промежуточных FAIL-попыток (диагностика, не PASS)

Все запуски — на чистой пересозданной БД unified_crm_g4_01a_verify, точный product SHA 518ebc18, test-only адаптированная копия harness под контракт 146-й схемы. Оригинальный harness и его FAIL на A12 сохранены отдельно в 05-smoke-uat/g4-original-fail* и в исходных apps/web/scripts (не изменялись).

| Run | Ошибка/причина |
|---|---|
| `518ebc18-adaptmy8hl2vk` | AssertionError(('invoice pay same-key identical body', 409, 200, '{"data":{"transaction":{"id":"87673299-d171-48fe-be70-13a068c6f4f2","projectId":"62c226d7-cc49-4c4b-896e-a35ae4aade7d","categoryId":"aa79bd55-337b-4946-b43f-1b0bce7badbe","counterpartyId":"05ec0202-7d71-4a23-9124-73400c820f95","invoic |
| `518ebc18-adaptmy8hlyw6` | AssertionError(('PUT', '/api/projects/b2fc1632-15b2-40eb-9653-0b7b4e9d00f5/designer-bonus', 'expected', 200, 'got', 409, '{"error":"Conflict","message":"Заработанный бонус нельзя изменить по сумме или получателю без корректирующей операции."}')) |
| `518ebc18-adaptmy8hmw9p` | NameError("name 'dec' is not defined") |
| `518ebc18-adaptmy8hniz5` | AssertionError(('PATCH', '/api/designer-bonuses/c4ac2018-9ad7-4af6-ace5-8e60d8b16661/mark-paid', 'expected', 200, 'got', 409, '{"error":"Conflict","message":"Не настроена активная категория расходов для выплат исполнителям."}')) |
| `518ebc18-adaptmy8hrtkf` | AssertionError(('POST', '/api/auth/login', 'expected', 200, 'got', 429, '{"error":"Слишком много попыток. Попробуйте позже."}')) |
| `518ebc18-adaptmy8hssug` | AssertionError({'id': '8a9b21ea-ea58-4ac1-affb-b7f299c0de35', 'projectId': '81a45ac7-2d75-4614-8c4c-f5ea8c0adcfa', 'designerId': '759f5646-7d7d-4a38-943f-1c9a04b3b5b8', 'percent': 0.05, 'amount': 25000, 'status': 'paid', 'paidAt': '2026-12-29T09:17:28.121Z', 'notes': 'G4-01A synthetic designer bonus |
| `518ebc18-adaptmy8htnqv` | AssertionError() |
| `518ebc18-adaptmy8huge5` | **PASS** (report.json в 05-smoke-uat/g4-adapted-report.json) |

Пояснения к FAIL-итерациям:
- invoice same-key identical expected 409 got 200 — контракт 146-й схемы: идемпотентный replay 200 с той же транзакцией; ожидания адаптированы без ослабления проверок.
- PUT designer-bonus 409 «Заработанный бонус нельзя изменить…» — продукт автосоздаёт бонус 10% при конвертации и начисляет при подписании/оплате; адаптация выставляет согласованные 5%/25000 штатным PUT до начисления.
- mark-paid 409 «Не настроена активная категория расходов для выплат исполнителям» — REL04-OBS-01; по решению Веры выполнен контролируемый bootstrap категории/Setting; исходный 409 и bootstrap-снимок сохранены.
- login 429 — дополнительный login bootstrap-администратора израсходовал 1 из 5 попыток; для функционального G4-стенда лимит поднят только в его env; security-стенд проверял дефолтные 5/мин (32/32).
- NameError dec, paidAt datetime-vs-string, manual expense delta — ошибки/устаревшие ожидания тестового harness; исправлены в копии, бизнес-проверки не ослаблены.

Эти файлы — JSON-отчёты неудачных прогонов; секретов не содержат (синтетические данные).
