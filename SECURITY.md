# Política de seguridad

## Cómo avisar de una vulnerabilidad

No abras una issue pública para un problema de seguridad. Avisa en privado:

1. Ve a la [pestaña Security](https://github.com/pylondata/redmine-mcpb/security) del repositorio.
2. Pulsa **Report a vulnerability** y explica el problema y cómo reproducirlo.

## Versiones con soporte

Solo la [última release](https://github.com/pylondata/redmine-mcpb/releases/latest) recibe correcciones de seguridad. Las vulnerabilidades del código heredado también se comunican al proyecto original, [StockLin/redmine-mcpb](https://github.com/StockLin/redmine-mcpb).

## Qué nos interesa especialmente

- Que la clave de API de Redmine se envíe a otro sitio que no sea la URL configurada, o que llegue al modelo
- Una forma de borrar datos, mover tickets, cambiar su tipo, cambiar la configuración del proyecto o cambiar muchos tickets a la vez **sin** la confirmación del usuario
- Leer o escribir archivos fuera de las carpetas permitidas para adjuntos

El modelo de amenaza es la inyección de instrucciones: texto guardado en Redmine (tickets, notas, páginas de wiki) que intenta que la IA use mal las herramientas.
