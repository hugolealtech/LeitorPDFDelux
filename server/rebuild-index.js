const { rebuildSearchIndex } = require("./notebooks");
rebuildSearchIndex().then(index => {
  console.log(`Indice reconstruido: ${Object.keys(index.notebooks).length} cadernos`);
}).catch(error => { console.error(error.message); process.exit(1); });
