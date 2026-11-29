# pi-etc

Приватный корень npm-workspaces с пятью публичными пакетами для [pi coding agent](https://buildwithpi.ai). Сам корень не публикуется.

## Пакеты

| Пакет | Версия | Что это |
|---|---|---|
| [`@e4779/skills`](packages/skills/README.md) | 0.2.1 | Набор скиллов: обычный markdown с манифестом pi |
| [`@e4779/shell-gate`](packages/shell-gate/README.md) | 0.2.0 | Расширение: проверяет команды bash (parse + ShellCheck) до их запуска |
| [`@e4779/whoami`](packages/whoami/README.md) | 0.2.0 | Расширение: имя модели и её сильные стороны — в системный промпт |
| [`@e4779/co-author`](packages/co-author/README.md) | 0.2.0 | Расширение: трейлер `Co-authored-by:` в `git commit` |
| [`@e4779/pi-recall`](packages/pi-recall/README.md) | 0.5.1 | Память между сессиями: поиск по транскриптам, CLI `pi-recall` |

Актуальная версия — в `packages/<name>/package.json` или в выводе `npm view @e4779/<name> version`.

## Установка на машину

Записи в `packages` файла `settings.json` агента pi, с точными версиями:

```json
{
  "packages": ["npm:@e4779/skills@0.2.1", "npm:@e4779/whoami@0.2.0"]
}
```

Ставится только то, что нужно машине.

## Разработка

```bash
npm install          # зависимости + pre-commit хук (postinstall)
npm run lint:skills  # frontmatter всех SKILL.md + данные скиллов
npm run typecheck    # tsc: пакеты расширений, проект pi-recall и riff
npm test             # bun test: все *.test.ts из корня
npm run gate         # гейт по staged-файлам — тот же, что в pre-commit
```

Нужны node, npm и bun. Хук перед коммитом гоняет `lint:skills`, `gate` и `tsk check .`; правила работы — в `AGENTS.md`.

## Структура

```
packages/                  пять пакетов, по директории на пакет
  skills/<name>/           скилл: SKILL.md (+ references/, scripts/)
apps/riff/                 консольный агент на pi-durable для локального llama.cpp;
                           приватный, не публикуется: apps/riff/README.md
tasks/                     карточки задач (tsk)
tools/                     gate.sh, install-hooks.mjs
scripts/                   lint-skills-data.sh
.github/workflows/         publish.yml
```

## Публикация

Push в `main` запускает `publish.yml`: typecheck, тесты, затем публикация через OIDC trusted publishing — без токенов в репозитории. Пакет уходит в npm, только если его версии там ещё нет: релиз — это поднятая `version` в `package.json` пакета.

## Граница

Машинная обвязка — имена машин, пути профилей, адреса, прокси — живёт в приватном профиле dot-pi, а не здесь.
