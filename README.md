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
- `MAX_UPLOAD_FILES`: quantidade maxima de arquivos por requisicao, padrao `20`.
- `MAX_FOLDER_DEPTH`: profundidade maxima das subpastas, padrao `3`.
- `MIN_FREE_DISK_MB`: folga minima em disco antes de iniciar um upload, padrao `100 MB`.
- `UPLOAD_CONCURRENCY`: uploads simultaneos no navegador, padrao `2`.
- `MAX_IMPORT_JSON_MB`: tamanho máximo do JSON de disciplinas, padrão `25`.
- `COMPRESS_ON_UPLOAD`: compacta PDFs ao importar, padrão `true`; a opção pode ser desligada por arquivo na interface.
- `UPLOAD_COMPRESSION_LEVEL`: perfil `leve`, `equilibrado` ou `maximo`, padrão `equilibrado`.
- `UPLOAD_COMPRESSION_MAX_MB`: acima desse tamanho a compressão é pulada para limitar tempo e uso temporário de disco, padrão `150` MB.

## Adicionar PDFs pela interface

Use **Adicionar PDFs** na area Apostilas ou arraste arquivos sobre a janela. A interface permite selecionar varios PDFs, escolher uma pasta existente ou criar uma nova, acompanhar progresso e cancelar/repetir envios.

O servidor recebe o multipart em streaming, valida assinatura, tamanho, integridade de PDF e protecao por senha. O nome e a subpasta sao sanitizados. Nomes existentes oferecem manter ambos, substituir com backup ou ignorar. PDFs identicos sao sinalizados pela resposta como duplicatas.

### Compactação na importação

A opção **Compactar ao importar** vem marcada e pode ser desligada em cada navegador. A escolha e o nível ficam salvos localmente. Os perfis Leve, Equilibrado e Máximo usam Ghostscript quando disponível e `pdf-lib` como alternativa. Só é gravado um resultado menor que o original e validado com a mesma quantidade de páginas; em falha, timeout, arquivo já otimizado ou tamanho acima de `UPLOAD_COMPRESSION_MAX_MB`, o original é mantido. O hash original também é guardado para que reenviar o mesmo arquivo continue sendo reconhecido como duplicata. A redução atua principalmente nas imagens e mantém o texto selecionável e pesquisável. A etapa usa arquivo temporário adicional; `MIN_FREE_DISK_MB` é preservado como margem e o servidor verifica espaço para essa cópia antes de compactar.

## Importar disciplinas

Na biblioteca, use **Importar disciplinas** e selecione um JSON de backup. Apenas a chave `disciplines` é lida; os demais dados pessoais nunca são armazenados, exibidos ou registrados. A prévia mostra disciplinas novas, já existentes e arquivadas. Após confirmar, o sistema cria as 15 pastas sem duplicar importações já registradas.

Cada disciplina recebe cor, peso e ordem no registro `data/disciplinas.json`. Renomear uma pasta atualiza o registro e os caminhos dos PDFs; o UUID dos PDFs não muda, portanto caderno e última página continuam vinculados.

## Organizar e mover arquivos

A biblioteca usa pastas à esquerda e itens à direita. Use a caixa de seleção por linha, Ctrl/Cmd+clique ou Shift+clique para selecionar várias apostilas. Ctrl/Cmd+A seleciona todos os PDFs visíveis e Esc limpa a seleção. Arraste para uma pasta ou use **Mover para…**, que é o caminho principal em celulares.

### Exibição em estante

O controle **Lista | Estante** alterna a visualização da pasta atual. Lista continua como padrão. A estante usa miniaturas locais da primeira página, carregadas sob demanda e guardadas em cache; sem Ghostscript ou se a miniatura falhar, aparece uma capa genérica. Filtro, ordenação, seleção, ações e movimentação permanecem disponíveis nos dois modos.

### Páginas automáticas nas anotações

Nos cadernos vinculados a uma apostila, **Página automática** vem ligada e carimba cada novo bloco com a página do PDF que estava visível quando você começou a escrever. O selo mantém essa página mesmo que o texto seja editado depois, e pode ser clicado para voltar ao ponto correspondente. A posição vertical é guardada quando o leitor a informa. Cadernos livres e anotações antigas não recebem carimbos retroativos. O botão **Marcar página** continua disponível para inserir um marcador manual; ao abrir um caderno integrado sozinho, clicar num selo abre o leitor diretamente naquela página.

Arquivos externos podem ser soltos sobre uma pasta ou sobre o painel da pasta ativa. Em conflito, escolha manter ambos, substituir com backup ou ignorar. Depois de mover, use **Desfazer** na mensagem por até 10 minutos.

PDFs com caderno aparecem agrupados na mesma linha como **Caderno integrado**. O vínculo usa o UUID do PDF, então arrastar ou mover o PDF também mantém seu caderno na pasta de destino. Em cada PDF, **Organizar em pasta** cria uma subpasta com o nome do arquivo sem a extensão `.pdf` e move o conjunto para ela; outras apostilas também podem ser arrastadas para essa subpasta.

Com uma pasta selecionada, **Nova pasta** cria uma subpasta nela. O menu de ações da pasta permite excluir sem digitar uma palavra de confirmação; por segurança, só pastas vazias podem ser excluídas. Use **Excluir caderno** na linha do caderno, com confirmação simples; a exclusão é permanente e o leitor oferece criar outro caderno integrado quando necessário.

Use **Excluir PDF** para remover permanentemente uma apostila da biblioteca. Se houver um caderno integrado, ele também será excluído. A confirmação informa que a ação não pode ser desfeita; PDFs e cadernos excluídos não geram backup e quaisquer backups anteriores desses itens também são apagados. Registros órfãos (arquivo já ausente do disco) são identificados e podem ser removidos pelo mesmo botão.

Em celulares, arrastar PDFs pode variar conforme o navegador e o sistema. O menu de movimento funciona por toque e teclado. A divisória é persistida e pode ser operada pelas setas esquerda/direita.

O botão **Tema escuro** no cabeçalho alterna entre os temas claro e escuro e lembra a escolha neste navegador. Em telas pequenas, nomes longos de PDFs quebram em várias linhas e as ações ficam abaixo do nome.

### Permissoes no Docker

O container roda com o usuario nao-root `node`. Garanta escrita em `./apostilas` montado no host:

```bash
sudo chown -R 1000:1000 ./apostilas ./data ./exportacao
sudo chmod -R u+rwX ./apostilas ./data ./exportacao
```

Se o host usa outro UID/GID, ajuste os numeros para o UID/GID do usuario que mantem os volumes ou aplique ACLs compatíveis, por exemplo `setfacl -m u:1000:rwx ./apostilas`. O arquivo pode ser validado com `docker compose exec leitor id`.

### Proxy reverso

Com Nginx, Traefik ou outro proxy, aumente os limites de corpo para pelo menos `MAX_PDF_SIZE_MB` por requisicao e permita varias partes. Exemplos:

- Nginx: `client_max_body_size 200m;` e `proxy_read_timeout 300s;`
- Traefik: configure limites do entrypoint/middleware conforme a versao utilizada e timeout de roteador/proxy adequado.

## PDF.js

O build oficial prebuilt fixado e `pdfjs-5.4.149-dist.zip`, obtido de `https://github.com/mozilla/pdf.js/releases/download/v5.4.149/pdfjs-5.4.149-dist.zip`. Esta salvo em `public/pdfjs/` sem recursos remotos.

A integracao salva/baixa fica em `public/pdfjs/custom/save-to-server.js`. A unica alteracao isolada no viewer e o import do script em `viewer.html`; o patch esta em `patches/pdfjs-save-integration.patch`. Para atualizar: baixar o novo prebuilt, aplicar o patch manualmente, confirmar APIs publicas e testar.

## Salvamento e identidade

Cada apostila recebe um UUID persistente em `data/registro.json`, independente do conteudo. O ETag SHA-256 controla conflito; ao salvar, o servidor cria backup em `data/backups/<id>/` antes da substituicao atomica.

Renomear/substituir: se o arquivo registrado desaparecer, ele vira orfao na biblioteca e pode ser vinculado por API/camada da interface ao novo caminho. Nome ou tamanho iguais nao provocam reconexao automatica.

## Cadernos

Os cadernos sao JSON em `data/cadernos/<id>.json`; a versao resolve conflitos entre dispositivos. O autosave ocorre com debounce de 800 ms e o texto usa sanitizacao no cliente e no servidor. Desenhos sao vetores JSON, nao bitmaps.

O editor Caderno 2.0 oferece formatação de texto, cores e marca-texto, páginas marcadas, quadros de desenho, exportação e exclusão individual de páginas (a última página é mantida). O estado de salvamento é anunciado e atualizado ao carregar ou salvar.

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

## Exportar PDF compactado

No leitor, use **Exportar PDF** para baixar uma copia compactada com as anotações atuais do pdf.js. Os niveis disponiveis são `leve`, `equilibrado` e `maximo`; o padrao é `equilibrado`. O servidor tenta Ghostscript quando esta disponivel e aplica a menor resposta valida como fallback do `pdf-lib`. Se nenhuma resposta ficar menor, devolve o original. O resultado possui o mesmo numero de paginas e nao altera o PDF, o registro, os backups ou os ETags no servidor.

## Uso no celular

No leitor com largura de até 800 px, use os botoes **PDF**, **Ambos** e **Caderno** para escolher o painel visivel; `Ambos` preserva a proporcao 65/35. No caderno, a barra pode ser recolhida pelo botao **Ferramentas**, mantendo todos os controles acessiveis por rolagem horizontal e toque.

## Limitacoes

- Autenticacao basica opcional por bearer token.
- Busca por texto usa indice JSON local, nao SQLite FTS.
- A conversao HTML->Markdown pode perder formatacoes nao representadas pelo Turndown.
- Salvar PDF exige o mecanismo `saveDocument()` do pdf.js instalado.
# LeitorPDFDelux
