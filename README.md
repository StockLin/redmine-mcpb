# Redmine para Claude Desktop

Fork de PylonData de [StockLin/redmine-mcpb](https://github.com/StockLin/redmine-mcpb) (licencia MIT), con todos los textos en español. Lo usamos para trabajar con Desk desde Claude Desktop.

Permite trabajar con Redmine en lenguaje natural: buscar tickets, cambiar su estado, añadir notas, imputar tiempo y editar la wiki.

## Instalación (2 minutos)

1. **Copia tu clave de API.** En Redmine, abre **Mi cuenta** → **Clave de acceso a la API** → **Mostrar** y cópiala.
   (También en `https://<tu-redmine>/my/api_key`.)
2. **Añade la extensión a Claude Desktop.**
   - **Mac:** haz doble clic en `redmine.mcpb`.
   - **Windows:** abre Claude Desktop → **Ajustes** → **Extensiones** y arrastra `redmine.mcpb` a la ventana. Si Windows pregunta con qué abrir el archivo, cancela.
3. Pulsa **Install** → **Configure**, escribe la **URL de Redmine** y la **clave de API**, y guarda.

Prueba: abre un chat nuevo y pide *"Lista mis tickets abiertos de Redmine"*.

> - Claude Desktop muestra un aviso en rojo con las extensiones que no son del directorio de Anthropic. Es normal.
> - ¿Error 401? Vuelve a pegar la clave de API. ¿"Redirigido" o una página de inicio de sesión? Pide al administrador que active **Administración → Configuración → API → Activar el servicio web REST** y que la API no pase por la página de inicio de sesión.
> - Desk solo acepta conexiones desde las IPs autorizadas: usa la extensión desde el ordenador de la oficina.
> - Para actualizar, instala el nuevo `redmine.mcpb` igual que la primera vez. La configuración se mantiene.

## Qué puedes pedir

- "Enséñame mis tickets abiertos del proyecto Support"
- "Lee el #123 y sus notas, y cambia el código para hacer lo que pide" *(necesita una herramienta de código como Claude Code, ver abajo)*
- "Actualiza la página de la wiki Notas de versión con lo que cerramos en los #120–#125"
- "Pasa el #123 a DOING y añade una nota: empezado con la parte de la API"
- "Imputa 2 horas al #123 como Development"
- "Borra el #130" *(siempre te pregunta antes)*

## Seguridad

- **Solo tus permisos.** Usa tu propia clave de API: no puede hacer nada que tú no puedas hacer en Redmine.
- **Pregunta antes de los cambios delicados.** Borrar, mover un ticket a otro proyecto, cambiar su tipo, cambiar la configuración del proyecto o cambiar 5 tickets o más a la vez esperan tu aprobación.
- **Tu clave solo va a tu Redmine.** Las peticiones solo van a la URL configurada. Claude Desktop guarda la clave cifrada y Claude nunca la ve.
- **Adjuntos** solo desde o hacia las carpetas que elijas en la configuración de la extensión. No sigue enlaces que salgan de ellas, no toca archivos ni carpetas ocultos y nunca sobrescribe un archivo. Elige una carpeta solo para esto (por ejemplo `Descargas/Redmine`), no tu carpeta personal entera.
- **Solo https.** No acepta una URL de Redmine con http (salvo `localhost`), para que la clave nunca viaje sin cifrar.

## Uso con Claude Code y otros clientes MCP

Es un servidor MCP estándar, así que las herramientas de código que ejecutan servidores MCP locales (Claude Code, Cursor, VS Code, Windsurf...) también pueden usarlo, por ejemplo para leer un ticket e implementarlo. Necesita Node.js 20.11 o posterior.

1. Consigue `server/index.mjs`: descomprime `redmine.mcpb` (es un zip) o constrúyelo con `npm install && npm run build`.
2. Añádelo a tu cliente:

   ```bash
   claude mcp add redmine \
     --env REDMINE_URL=https://redmine.example.com \
     --env REDMINE_API_KEY=tu-clave \
     -- node /ruta/a/server/index.mjs
   ```

   O, en clientes con configuración JSON:

   ```json
   {
     "mcpServers": {
       "redmine": {
         "command": "node",
         "args": ["/ruta/a/server/index.mjs"],
         "env": { "REDMINE_URL": "https://redmine.example.com", "REDMINE_API_KEY": "tu-clave" }
       }
     }
   }
   ```

   Para permitir adjuntos, añade carpetas al final de `args`, por ejemplo `"args": ["/ruta/a/server/index.mjs", "/Users/yo/Downloads"]`.

## Para desarrollo

```bash
npm install
npm test               # comprueba el idioma y lanza las pruebas contra un Redmine falso en memoria
npm run pack           # genera redmine.mcpb
npm run release 1.2.0  # sube la versión, prueba, etiqueta y hace push; CI publica la release
```

| Ruta | Para qué |
|---|---|
| `src/tools/` | Las herramientas: lectura, escritura, borrado, adjuntos y la genérica `redmine_request` |
| `src/lookup.ts` | Convierte nombres en ids preguntando a tu Redmine en el momento; nada está fijado en el código |
| `src/confirm.ts` | Confirmación: elicitation de MCP si el cliente la admite; si no, un token de un solo uso |
| `src/redmine.ts` | Cliente de la API; solo habla con el Redmine configurado y quita `api_key` de las respuestas |
| `scripts/check-lang.mjs` | Falla si algún texto contiene caracteres chinos |
| `manifest.json` | Datos de la extensión, formulario de instalación y la única fuente del número de versión |

Herramientas: `list_issues`, `get_issue`, `list_projects`, `get_project_options`, `list_time_entries`, `create_issue`, `update_issue`, `bulk_update_issues`, `log_time`, `upload_attachment`, `download_attachment`, `delete_issue`, `delete_time_entry`, `redmine_request`, `confirm_action`.

Las convenciones del proyecto (versiones, seguridad, pruebas) están en [CLAUDE.md](CLAUDE.md).

## Licencia

[MIT](LICENSE). Copyright del proyecto original de StockLin; los cambios de este fork son de PylonData.
