# Progresso

## Fase 0
- Data: 2026-12-16
- Ambiente: Node 22.22.1; npm 9.2.0; Docker 29.9.1; Docker Compose v5.
- Porta 8096 escolhida porque 8095 ja estava ocupada.

## Fases 1-11
- Data: 2026-12-16
- Resultado: implementacao inicial completa em Express, Docker Compose, pdf.js 5.4.149, API de arquivos/cadernos, busca local, exportacao ZIP/SVG e interface responsiva.
- Verificacoes executadas:
  - `npm test`: passou, 2 testes unitarios.
  - `npm run test:e2e`: passou, criacao de caderno livre, preenchimento e busca basica.
  - `npm run test:all`: passou.
  - `/health`: retornou HTTP 200 e `{"status":"ok"}`.
  - Range HTTP da API: retornou 206 com 100 bytes solicitados.
  - `docker compose up -d --build`: passou apos adicionar `pdf-lib` como dependencia runtime.
  - `docker compose ps`: container `healthy`.
  - `npm audit --omit=dev`: 0 vulnerabilidades.

  ## Fase 1 — API de upload
  - Data: 2026-12-16
  - Resultado: criado `POST /api/files/upload` com Busboy, streaming, limite por arquivo, validação de assinatura/PDF.js, pasta sanitizada, UUID, ETag, duplicata, conflitos e fsync/link/rename.
  - Verificacoes executadas:
    - `npm test`: passou, 8 testes incluindo upload múltiplo multipart em diretório temporário isolado.
    - Diretórios temporários usados em todos os testes novos; nenhum teste escreveu em `./data` ou `./apostilas`.

    ## Fase 2 — Interface de envio
    - Data: 2026-12-16
    - Resultado: adicionados botão múltiplo, zona de arrastar-e-soltar, pasta destino, fila com progresso/cancelamento/repetição, diálogo de conflito e atualização da biblioteca.
    - Verificacoes executadas:
      - `npm run test:e2e`: passou com Playwright em diretórios temporários.
      - Desktop 1440x900: seleção múltipla, arrastar-e-soltar, conflito substituir e inválido passaram.
      - Mobile 390x844: página recarregada sem rolagem horizontal.

      ## Fase 3 — Operacao e documentacao
      - Data: 2026-12-16
      - Resultado: README atualizado com variaveis de upload, proxy reverso e permissoes; endpoint `/api/config` expõe limites ao navegador; logs estruturados registram upload.
      - Verificacoes executadas:
        - `npm run test:all`: passou, 8 testes unitarios e E2E basico/upload.
        - `npm audit --omit=dev`: passou com 0 vulnerabilidades.
        - `docker compose up -d --build`: passou.
        - `/health`: HTTP 200 e container `healthy`.
        - POST multipart real no container: sucesso com 1 arquivo, UUID, ETag e resposta individual.

        ## Fase 1 — Modelo de pastas e importacao
        - Data: 2026-12-16
        - Resultado: criado o modelo `disciplinas.json`, prévia multipart, confirmação idempotente, normalização segura e CRUD de pastas.
        - Verificacoes executadas:
          - `npm test`: passou, incluindo fixture com 15 disciplinas, repetição, pasta preexistente, nome malicioso e renomeação de PDF vinculado por UUID.

          ## Fase 2 — Movimentacao de arquivos
          - Data: 2026-12-16
          - Resultado: criado o lote de movimentação por UUID, manter ambos/substituir/ignorar, desfazer com 10 minutos e movimentação lógica de cadernos livres.
          - Verificacoes executadas:
            - `npm test`: passou, incluindo mover vários conceitos por UUID, conflitos, backup na substituição e origem ocupada no desfazer.

## Fase 3 — Novo layout da biblioteca
- Data: 2026-12-16
- Resultado: biblioteca mestre-detalhe com coluna pastas, divisória persistida, gaveta móvel, pastas virtuais, filtro/ordenação e lista combinada de PDFs/cadernos.
- Verificacoes executadas:
            - `npm run test:all`: passou, incluindo E2E desktop/mobile existente com upload.
            - Sintaxe de `public/app.js` validada com `node -c`.

## Fase 4 — Selecao e arrastar e soltar
- Data: 2026-12-16
- Resultado: seleção por caixa/Ctrl/Shift/Esc, barra de ação, mover por menu, arrastar arquivos internos/externos e desfazer integrado ao layout.
- Verificacoes executadas:
            - `npm run test:all`: passou com Playwright desktop 1440x900 e celular 390x844.
            - E2E ampliado: upload múltiplo, soltura externa, importação das 15 disciplinas, movimento e gaveta móvel.

## Fase 5 — Documentacao e entrega
- Data: 2026-12-16
- Resultado: README atualizado com importação apenas da chave `disciplines`, organização/movimentação, atalhos e variáveis; Docker validado ponta a ponta.
- Verificacoes executadas:
            - `npm run test:all`: passou em unidade e Playwright.
            - `npm audit --omit=dev`: 0 vulnerabilidades.
            - `docker compose up -d --build`: passou e container ficou `healthy`.
            - Fluxo Docker real: 15 disciplinas importadas, dois PDFs enviados para DIREITO CIVIL e dois movidos para DIREITO CONSTITUCIONAL.

## Correcao visual da biblioteca
- Data: 2026-12-16
- Resultado: folha `public/app.css` substituída por tema mestre-detalhe coerente, removendo a regra antiga `main` em três colunas.
- Verificacoes executadas:
            - Container reconstruído e saudável em 8096.
            - Playwright confirmou fundo aplicado, layout flex desktop e gaveta móvel sem rolagem horizontal.

## Correcao visual do leitor
- Data: 2026-12-16
- Resultado: links CSS/JS receberam versão de cache, HTML sem cache e estilos dedicados ao cabeçalho/divisória/painéis foram aplicados em `/leitor.html`.
- Verificacoes executadas:
            - Playwright abriu o leitor real e confirmou `display:flex`, fundo do painel lateral e cabeçalho estilizado.
            - `/app.css?v=20261216` respondeu com `Cache-Control: no-cache, no-store, must-revalidate`.

## Ajuste de viewport e monitores
- Data: 2026-12-16
- Resultado: leitor agora acompanha viewport visual, resize e orientação; painel de caderno limitado em ultrawide; altura mobile ajustada ao cabeçalho real.
- Verificacoes executadas:
            - `npm run test:all`: passou com verificações E2E do leitor em 390x844 e 3840x2160.
            - Confirmado que o painel lateral não passa de 960 px em ultrawide e que o layout não excede a altura da viewport mobile.

## Pastas aninhadas e exclusao simplificada
- Data: 2026-12-16
- Resultado: PDFs e cadernos integrados aparecem agrupados; mover ou arrastar um PDF mantém seu vínculo por UUID. Cada PDF pode ser organizado em uma subpasta com o mesmo nome-base, e PDFs podem ser soltos em subpastas. Cadernos podem ser excluídos com confirmação simples e backup; pastas têm ação de exclusão sem digitação e só são removidas quando vazias.
- Verificacoes executadas:
  - `npm run test:all`: passou, 17 testes unitarios e E2E em diretorios temporarios, incluindo exclusao, backup, mover caderno integrado, criar subpasta e arrastar PDF para ela.
  - `git diff --check` e `node -c` nos scripts alterados: passaram.
  - E2E reserva uma porta temporaria para não colidir com uma instancia em execucao.
  - `docker compose up -d --build`: passou; container ficou `healthy`, `/health` retornou `{"status":"ok"}` e os assets atualizados foram servidos na porta 8096.

## Exclusao de PDFs, arvore de pastas e Caderno 2.0
- Data: 2026-12-16
- Resultado: adicionada a exclusao de PDF com backup e exclusao conjunta do caderno integrado; a biblioteca apresenta pastas aninhadas como arvore expansivel; o editor de cadernos oferece cores, marca-texto, marcadores de pagina e exclusao individual de paginas. Atualizado o README.
- Verificacoes executadas:
  - `node -c public/notebook.js && node -c public/app.js && node -c server/index.js && node -c tests/e2e.js`: passou.
  - `git diff --check`: passou.
  - `npm run test:all`: passou, 17 testes unitarios e E2E isolado. O E2E verificou arvore aninhada, recursos de caderno após recarregar, exclusao de PDF+caderno e backups em diretorios temporarios.
  - `docker compose up -d --build`: passou; container ficou `healthy` e `http://localhost:8096/health` retornou `{"status":"ok"}`. HTML e CSS atualizados confirmados pela porta 8096.

## Exclusao permanente, responsividade e tema escuro
- Data: 2026-12-16
- Resultado: exclusão de PDFs e cadernos agora é permanente e remove também os backups anteriores desses itens; registros de PDFs órfãos também podem ser removidos. A leitura da biblioteca não regrava o registro sem alterações, evitando que uma atualização concorrente ressuscite uma exclusão. A interface informa que a ação não pode ser desfeita. O tema escuro passou a alternar e persistir a preferência; em telas pequenas, nomes longos quebram em linhas e as ações ficam abaixo do nome.
- Verificacoes executadas:
  - `npm run test:all`: passou (17 testes unitarios e E2E); o E2E verificou remoção física dos arquivos, dos backups anteriores e de registro órfão, além do tema persistente e layout mobile.
  - `node -c` nos scripts alterados e `git diff --check`: passaram.
  - Verificação de exclusão em container Docker com volumes temporários: PDF físico e registro órfão removidos; o E2E isolado também confirmou a remoção do caderno vinculado e dos backups anteriores. Os diretórios reais não foram usados.
  - `docker compose up -d`: serviço ficou `healthy`; `/health` retornou `{"status":"ok"}` e assets versão `20261216-3` foram servidos na porta 8096.

## Responsividade, exportação compactada e reorganização do caderno
- Data: 2026-12-16
- Resultado: adicionada compressão PDF opcional com Ghostscript e fallback `pdf-lib`, exportação separada no leitor, alternador móvel PDF/Ambos/Caderno, tema escuro coerente no leitor e no caderno, refinamentos responsivos da biblioteca e organização da barra do caderno em grupos com controles compactos e acessíveis.
- Verificacoes executadas:
  - Novos testes unitários em `tests/compress.test.js` validam PDF válido, assinatura inválida, limite e isolamento dos diretórios reais.
  - Novo E2E `tests/e2e-ui.js` cobre biblioteca, leitor e caderno em larguras móvel, tablet e desktop, persistência do alternador e tema escuro.
  - `node -c` nos scripts alterados e `git diff --check` executados após a implementação.

## Rodada 2 — contraste, compactação na importação e estante
- Data: 2026-12-16
- Resultado: corrigidas superfícies e textos do tema escuro, mantendo o editor do caderno como papel claro com texto escuro; extraída a compressão para `server/compression.js`, aplicada opcionalmente ao upload com hash original para detecção de duplicatas; adicionadas miniaturas JPEG em cache e a visualização opcional em estante. Lista segue como padrão.
- Verificações executadas:
  - `node -c` nos JS alterados e `git diff --check`: passaram.
  - `npm run test:all`: passou, 23 testes unitários/HTTP e os E2E existentes e novos.
  - E2E Playwright verificou contraste em biblioteca, caderno e leitor nos dois temas; interação de seleção/mover, barra do caderno, persistência e estante em 360, 390, 768 e 1440 px.
  - Testes novos verificaram upload sem compactar byte a byte, compactação e hash original, fallback em falha, cache/regeneração/limpeza de miniaturas e 404 HTTP.
  - `npm audit --omit=dev`: 0 vulnerabilidades.
  - `docker compose up -d --build`: passou; container `healthy` e `/health` retornou `{"status":"ok"}`.
  - Smoke check isolado no container Node 22/Ghostscript: miniatura JPEG válida e compressão sem aumento de tamanho, com uma página preservada.
  - Versão de cache alterada para `20261216-4` nos assets referenciados pelas páginas.

## Correção do carimbo automático durante digitação
- Data: 2026-12-17
- Resultado: o editor define `p` como separador padrão e agrupa os nós inline soltos num único parágrafo, preservando o cursor ao digitar, colar ou trocar de aba. O carimbo apenas adiciona metadados ao bloco existente. Ao carregar, blocos consecutivos de um caractere com a mesma página são fundidos e salvos. O fundo dos blocos com `data-page` fica transparente, preservando estilos de marca-texto inline. Asset `notebook.js` atualizado para `20261217-5`.
- Verificações executadas:
  - `npm run test:all`: passou com 23 testes unitários e todos os E2Es; a verificação visual de capas foi ignorada por falta do Ghostscript no host.
  - Novo `tests/e2e-notebook-input.js`: digitou `dfdfadfad`, Enter e `abc`, validou exatamente dois parágrafos, referências, margem, fundo transparente, persistência após recarga e fusão/salvamento dos nove blocos legados.
  - `node -c` nos scripts alterados e `git diff --check`: passaram.

## Rodada 4 — referências de página fora do texto do caderno
- Data: 2026-12-17
- Resultado: selos automáticos agora ficam como `data-page`/`data-pos` nos blocos e são exibidos na margem, com navegação acessível e agrupamento por sequência. A migração remove os links automáticos antigos ao abrir e salvar o caderno; marcadores manuais permanecem. Quadros recebem e exportam referência de página. O Markdown exporta comentários `<!-- p. N -->`, e a busca ignora rótulos automáticos legados. Criado E2E Playwright dedicado; atualizado apenas o teste legado autorizado para refletir a exclusão dos selos automáticos da busca. Script do caderno atualizado para `20261217-4`.
- Verificações executadas:
  - `npm run test:all`: passou, 23 testes unitários e todos os E2Es executados; o E2E visual das capas foi ignorado porque Ghostscript não está instalado no host.
  - Novo `tests/e2e-notebook-page-meta.js`: validou páginas 1/3 sem texto de selo, parágrafo vazio, margem e navegação, quadro na página 2, migração do formato antigo, marcador manual, ZIP/Markdown limpos e ausência dos selos na busca.
  - `node -c` nos scripts alterados e `git diff --check`: passaram.

## Miniaturas da biblioteca e páginas automáticas no caderno
- Data: 2026-12-17
- Resultado: corrigida a sobreposição do fallback sobre a miniatura da estante; adicionadas capas pequenas na lista e caixas de seleção com visual compacto e área de toque de 44 px. Cadernos vinculados agora carimbam blocos novos com a página atual do PDF, preservam a página em edições posteriores e permitem navegar pelo selo, incluindo posição vertical quando disponível. Cadernos livres e conteúdo antigo seguem sem carimbos automáticos.
- Verificações executadas:
  - `node -c` nos scripts alterados e `git diff --check`: passaram.
  - `npm run test:all`: passou com 23 testes unitários/HTTP e os E2E antigos e novos.
  - `tests/e2e-notebook-auto.js`: verificou páginas 1 e 3, Enter, edição sem recarimbo, clique e retorno à página, parâmetro `?page=`, recarga, caderno livre, opção desligada, marcador manual, sanitização, busca, exportação Markdown/ZIP e impressão.
  - `tests/e2e-covers.js`: presente no fluxo; pulou a verificação visual da miniatura porque Ghostscript não está instalado no host.
  - `tests/e2e-shelf.js` e `tests/e2e-contrast.js`: passaram sem alteração.
  - Assets da biblioteca, leitor e caderno atualizados para `20261217-2`. O script personalizado de salvamento usa `Cache-Control: no-cache, no-store, must-revalidate`; `public/pdfjs/web/viewer.html` permaneceu intacto.
## Refluxo da colagem do textLayer do PDF.js
- Data: 2026-12-17
- Resultado: colagens que incluem o textLayer do PDF.js usam texto puro refluído, juntam linhas, desfazem hífen de quebra antes de minúscula e separam parágrafos apenas por linha em branco. Os parágrafos inseridos recebem a referência da página atual. Ctrl/Cmd+Shift+V mantém a colagem simples e outras origens seguem o comportamento existente. Asset `notebook.js` atualizado para `20261217-6`.
- Verificações executadas:
  - Novo `tests/e2e-notebook-pdf-paste.js`: validou cinco linhas, hifenização, dois parágrafos, metadados/margem e Ctrl+Shift+V sem refluxo.

## Ferramentas e exportação Obsidian
- Data: 2026-12-17
- Resultado: grupo Obsidian adicionado ao caderno com callouts, marcações inline e tarefas persistentes; nova rota de exportação ZIP mantém o export existente intacto e inclui frontmatter, abas, referências PDF opcionais e SVGs dos quadros.
- Verificações executadas:
  - Novos testes Playwright de controles Obsidian e exportação ZIP adicionados ao fluxo `test:all`.
## Saída e paginação dos callouts
- Data: 2026-12-17
- Resultado: callouts podem ser abandonados por Enter duplo, Escape, setas ou botão; a referência de página fica nos blocos internos e dados antigos do callout migram para o primeiro bloco. O editor justifica parágrafos e listas e alinha títulos à esquerda.
- Asset do caderno atualizado para `20261217-7`.
## Colagem estruturada do PDF.js
- Data: 2026-12-17
- Resultado: o viewer copia HTML próprio com parágrafos e metadados de página, aplica negrito/itálico quando a fonte corresponde ao texto e mantém o texto puro existente. O caderno sanitiza e preserva a formatação/página, com fallback que reconhece quebras de parágrafo por pontuação e comprimento.
- Asset do caderno atualizado para `20261217-8`.
- Verificações: novo `tests/e2e-notebook-callouts-pdf-rich.js` cobre saída/migração de callouts, metadados 3 e 7, cópia PDF.js com fonte Bold/Oblique, colagem rica e fallback.

## Correção: colar texto copiado do PDF no caderno
- Data: 2026-12-17
- Causa: a camada de texto do pdf.js interrompe o evento `copy` (`stopEvent`) antes que ele chegue ao `document`; o ouvinte de `save-to-server.js` nunca rodava, e o caderno recebia só texto puro, uma linha do PDF por linha.
- Resultado (`public/pdfjs/custom/save-to-server.js`): ouvinte de `copy` passa para a fase de captura; parágrafos detectados pela entrelinha típica da página (mediana) e pelo recuo, e não mais por 1,4× a altura da linha (que quebrava cada linha em livros com entrelinha larga); hifenização de fim de linha desfeita (mantém o hífen em enclíticos e compostos, ex.: "diz-se", "Estados-Membros"); se a montagem rica falhar, o texto segue com marcador `textLayer` para o refluxo já existente.
- Verificações executadas:
  - `npm test`: 23/23.
  - Novo `tests/e2e-notebook-pdf-copy-real.js` (incluído em `test:e2e`): falha na versão anterior e passa na corrigida (2 parágrafos, negrito, `data-page`, hifenização desfeita, justificado).
  - E2E de caderno, callouts, Obsidian e colagem anteriores: passaram.
