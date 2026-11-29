# pi-etc — гид для агента

Приватный корень npm-workspaces с пятью публичными пакетами. Каталог и установка — в `README.md`; здесь — где что лежит и как проверять.

## Расширения

Четыре пакета, у каждого своя инструкция рядом с кодом — читать до правок:

- `packages/whoami/` — идентичность модели в системном промпте. Профили моделей — сильные стороны поведения, а не характеристики: `packages/whoami/README.md`.
- `packages/co-author/` — трейлер `Co-authored-by:`; формат карты идентичностей: `packages/co-author/README.md`.
- `packages/shell-gate/` — клапан для команд bash; слои, коды, выключатели: `packages/shell-gate/README.md`.
- `packages/pi-recall/` — память между сессиями: CLI, расширение и скилл; как пользоваться: `packages/pi-recall/README.md`.

## Приложения

- `apps/riff/` — консольный агент на pi-durable для локального llama.cpp. Приватный, не публикуется; инструкция рядом с кодом: `apps/riff/README.md`.

## Скиллы

Скилл — директория `packages/skills/<name>/` с `SKILL.md`. Новый скилл — это две вещи: директория и строка `"./<name>"` в `pi.skills` файла `packages/skills/package.json`. Без записи в манифесте pi скилл не загрузит.

## Разработка

```bash
npm install          # зависимости + pre-commit хук
npm run lint:skills  # frontmatter всех SKILL.md + данные скиллов
npm run typecheck
npm test
npm run gate         # гейт по staged-файлам, как в pre-commit
```

Нужны node, npm и bun; для третьего шага хука — tsk (без него шаг пропускается с предупреждением).

## Гейт pre-commit

Хук ставит `tools/install-hooks.mjs` (запускается из `postinstall`). Три шага подряд, любой провал блокирует коммит:

1. `npm run lint:skills`.
2. `npm run gate` — `tools/gate.sh` по staged-файлам: `bash -n` для `.sh`; typecheck, если среди staged есть `.ts` или `.mjs` под `packages/` или `apps/`; тесты, если затронут `packages/pi-recall`, `packages/co-author`, `apps/riff` или любой `*.test.ts`.
3. `tsk check .`.

Хук проверяет рабочее дерево, а не индекс.

## Задачи — `tasks/`

Карточки ведутся инструментом tsk; путь файла — идентификатор карточки.

- Статусы: `pending` | `in-progress` | `done` | `cancelled`. Статус — единственный жизненный цикл.
- Карточки не удаляют, не переименовывают и не архивируют. Решение — свободным текстом в теле.
- Взял задачу — поставь `in-progress`; закрыл — `done` с текстом решения.
- Перед отчётом о готовности — `tsk check .` из корня репозитория.

## Публичный репозиторий

Репозиторий публичный: в файлах и сообщениях коммитов не бывает имён машин, путей профилей, адресов, прокси и рабочей идентичности. Всё это живёт в приватном профиле dot-pi.

Коммиты: Conventional Commits, тема по-английски до 72 символов, «почему» — в теле.

## Публикация

Push в `main` запускает `.github/workflows/publish.yml`: typecheck, тесты, затем публикация через OIDC trusted publishing. Пакет уходит в npm, только если его версии там ещё нет: релиз — это поднятая `version` в `package.json` пакета.
