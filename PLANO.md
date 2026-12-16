# Plano

- Estrutura: `server/`, `public/`, `public/pdfjs/`, `public/vendor/`, `apostilas/`, `data/`, `exportacao/`, `tests/`, `patches/`.
- Stack: Node.js 22 LTS, Express, JavaScript puro e Docker Compose.
- PDF.js: build oficial prebuilt 5.4.149.
- Identidades PDF: UUID persistente em `data/registro.json`; ETag SHA-256 da versao atual.
- Cadernos: JSON em `data/cadernos/`, backups em `data/cadernos-backups/`.
- Busca: indice derivado JSON em `data/indice-busca.json`, recomposto apos salvar ou por comando.
- Escritas: temporario na pasta de destino, fsync, rename atomico e backup anterior.
