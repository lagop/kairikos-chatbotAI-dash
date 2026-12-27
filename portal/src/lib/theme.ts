// El tema que se está viendo, a partir del atributo `data-theme` de <html>.
//
// Sin atributo es SIEMPRE claro: globals.css no mira la preferencia del sistema
// desde WP-32. El botón de tema sí la miraba, y con el sistema en oscuro creía
// estar en oscuro viendo la página en claro: el primer clic «cambiaba» a claro
// y no pasaba nada (26/12/2026).
export type Theme = 'light' | 'dark';

export function themeFromAttribute(attr: string | undefined): Theme {
  return attr === 'dark' ? 'dark' : 'light';
}
