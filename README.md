# Leitor de Apostilas

Aplicacao web self-hosted em Docker Compose para ler PDFs, salvar anotacoes nativas no servidor e manter cadernos de anotacoes. Tudo roda localmente, sem CDN ou telemetria.

## Subir

```bash
cp .env.example .env
docker compose up -d --build
```

Acesse `http://localhost:8096`. Coloque PDFs em `./apostilas` antes ou enquanto o container estiver rodando.

## Variaveis

- `PORT`: porta host/container, padrao `8096`.
- `AUTH_TOKEN`: quando preenchido, exige `Authorization: Bearer <token>`.
- `MAX_PDF_SIZE_MB`: limite de upload, padrao `200`.
- `BACKUP_RETENTION`: quantidade de backups PDF/caderno mantidos, padrao `10`.

## PDF.js

O build oficial prebuilt fixado e `pdfjs-5.4.149-dist.zip`, obtido de `https://github.com/mozilla/pdf.js/releases/download/v5.4.149/pdfjs-5.4.149-dist.zip`. Esta salvo em `public/pdfjs/` sem recursos remotos.

A integracao salva/baixa fica em `public/pdfjs/custom/save-to-server.js`. A unica alteracao isolada no viewer e o import do script em `viewer.html`; o patch esta em `patches/pdfjs-save-integration.patch`. Para atualizar: baixar o novo prebuilt, aplicar o patch manualmente, confirmar APIs publicas e testar.

## Salvamento e identidade

Cada apostila recebe um UUID persistente em `data/registro.json`, independente do conteudo. O ETag SHA-256 controla conflito; ao salvar, o servidor cria backup em `data/backups/<id>/` antes da substituicao atomica.

Renomear/substituir: se o arquivo registrado desaparecer, ele vira orfao na biblioteca e pode ser vinculado por API/camada da interface ao novo caminho. Nome ou tamanho iguais nao provocam reconexao automatica.

## Cadernos

Os cadernos sao JSON em `data/cadernos/<id>.json`; a versao resolve conflitos entre dispositivos. O autosave ocorre com debounce de 800 ms e o texto usa sanitizacao no cliente e no servidor. Desenhos sao vetores JSON, nao bitmaps.

## Busca

A busca usa indice derivado JSON em `data/indice-busca.json`, atualizado em cada escrita.

```bash
npm run search:rebuild
```

Desenhos nao sao pesquisaveis.

## Exportacao

Use o botao Exportar no caderno para baixar um ZIP com Markdown e SVG por quadro. Marca-texto puro nao tem cor equivalente em Markdown; a convencao usada e `==texto==` na pagina exportada.

## Backup e restauracao

```bash
./scripts/backup-data.sh
./scripts/restore-data.sh data-backup-AAAA.tar.gz
```

O volume `./data` contem cadernos, registro, estado, indice e backups. PDFs ficam em `./apostilas`.

## Testes

```bash
npm test
npx playwright install chromium
npm run test:all
```

## Limitacoes

- Autenticacao basica opcional por bearer token.
- Busca por texto usa indice JSON local, nao SQLite FTS.
- A conversao HTML->Markdown pode perder formatacoes nao representadas pelo Turndown.
- Salvar PDF exige o mecanismo `saveDocument()` do pdf.js instalado.
