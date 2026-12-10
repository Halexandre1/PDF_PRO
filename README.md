<div align="center">

<img src="assets/img/icon.svg" width="88" alt="Ícone do Editor de PDF PRO">

# Editor de PDF PRO

**Junte, organize e edite PDFs direto no navegador, sem enviar nenhum arquivo para servidores.**

[**Abrir o aplicativo**](https://halexandre1.github.io/PDF_PRO/) · [Recursos](#recursos) · [Privacidade](#privacidade) · [Atalhos](#atalhos-de-teclado) · [Novidades](CHANGELOG.md)

![Versão](https://img.shields.io/badge/versão-4.0.0-4f46e5) ![Sem servidor](https://img.shields.io/badge/processamento-100%25%20local-10b981) ![PWA](https://img.shields.io/badge/PWA-funciona%20offline-0ea5e9)

<img src="docs/tela-inicial.png" alt="Tela inicial do Editor de PDF PRO" width="860">

</div>

---

## Por que este editor?

Inspirado na praticidade de serviços on-line de PDF, o **Editor de PDF PRO** reúne num só lugar as ferramentas usadas no dia a dia e acrescenta recursos que fazem falta neles, como **desfazer/refazer**, **assinatura repetida em todas as páginas** e **numeração que pula a capa**. Seus documentos **nunca saem do seu computador**.

## Recursos

| Organizar | Editar | Documento |
|---|---|---|
| Juntar vários PDFs | Caixa de texto (fonte, cor, tamanho, negrito, itálico, espaçamento) | Desfazer e refazer (até 30 passos) |
| Reordenar arrastando ou pelas setas | Assinatura, selo ou logotipo (PNG/JPG) posicionável e redimensionável | Propriedades: título, autor, assunto e palavras-chave |
| Girar ±90° | Repetir texto ou imagem em **todas as páginas** | Visualização ampliada de página |
| Duplicar páginas | Marca d'água centralizada (diagonal ou horizontal, cor e opacidade) | Imagens JPG/PNG/WEBP viram páginas de PDF |
| Extrair selecionadas para um novo PDF | Numeração de páginas (formato, posição, número inicial e página inicial) | Importação de PDFs com restrição de edição (convertidos em imagem, com aviso) |
| Substituir página, inserir em branco, inverter ordem, excluir | | Tema claro/escuro e atalhos de teclado |

<table>
<tr>
<td><img src="docs/area-de-trabalho.png" alt="Área de trabalho com miniaturas e ferramentas"></td>
<td><img src="docs/editor.png" alt="Editor de texto e assinatura"></td>
</tr>
<tr>
<td align="center"><sub>Área de trabalho: seleção múltipla, arrastar para reordenar e ferramentas ao lado</sub></td>
<td align="center"><sub>Editor: texto e assinatura posicionados livremente</sub></td>
</tr>
</table>

## Privacidade

- Todo o processamento é feito no navegador, com [pdf-lib](https://pdf-lib.js.org) e [PDF.js](https://mozilla.github.io/pdf.js/).
- As bibliotecas ficam **dentro do próprio repositório** (`vendor/`). O app não carrega scripts, fontes ou ícones de CDNs e não usa rastreamento nem analytics.
- O *service worker* (`sw.js`) guarda apenas os arquivos do próprio aplicativo, para que ele funcione offline. Os seus PDFs nunca são armazenados nem enviados.

## Como usar

**On-line:** acesse <https://halexandre1.github.io/PDF_PRO/>. No Chrome ou no Edge você pode instalá-lo como aplicativo pelo ícone de instalação da barra de endereço. Depois disso ele funciona sem internet e pode abrir PDFs pelo "Abrir com…" do sistema.

**No seu computador:**

```bash
git clone https://github.com/Halexandre1/PDF_PRO.git
cd PDF_PRO
python -m http.server 8000   # ou: npx serve
# abra http://localhost:8000
```

Também funciona abrindo o `index.html` com dois cliques. Nesse modo o navegador bloqueia *Web Workers*, então a renderização fica um pouco mais lenta e o modo offline fica desativado.

## Atalhos de teclado

| Atalho | Ação |
|---|---|
| `Ctrl` + `Z` / `Ctrl` + `Y` | Desfazer / refazer |
| `Ctrl` + `A` · `Esc` | Selecionar todas · limpar seleção |
| `Shift` + clique | Selecionar um intervalo |
| `Delete` | Excluir as páginas selecionadas |
| `R` / `Shift` + `R` | Girar +90° / −90° |
| `←` `→` · `Alt` + `←` `→` | Navegar · mover a página em foco |
| `Enter` | Visualizar a página em foco |
| `Ctrl` + `S` | Baixar o PDF |
| `?` | Mostrar todos os atalhos |

## Limitações conhecidas

- O texto usa as 14 fontes padrão do PDF (Helvetica, Times e Courier). Elas cobrem português e a maior parte dos idiomas ocidentais. Símbolos fora desse conjunto, como emojis e `✓`, são trocados por `?`, e o app avisa quando isso acontece.
- PDFs com **senha de abertura** não são aceitos. PDFs que só têm **restrição de edição** podem ser importados como imagem, e o texto deixa de ser selecionável.
- O editor **acrescenta** conteúdo ao PDF. Não é possível alterar o texto que já existe no documento original.
- Ainda não há compressão de PDF.

## Estrutura do projeto

```
index.html               Página única do aplicativo (com o sprite de ícones embutido)
assets/css/app.css       Estilos (tema claro/escuro, responsivo, sem frameworks)
assets/js/app.js         Lógica: estado, histórico, operações, editor e atalhos
assets/img/              Ícones do app e logotipo do autor
vendor/pdf-lib/          pdf-lib 1.17.1 (MIT)
vendor/pdfjs/            PDF.js 6.2.108 (Apache 2.0), empacotado como script clássico
manifest.webmanifest     Instalação como aplicativo (PWA)
sw.js                    Cache offline do aplicativo
tools/build-icons.py     Gera o sprite de ícones a partir do Font Awesome Free
docs/                    Capturas de tela
```

## Créditos

Desenvolvido por **HAlexandre**.

- [pdf-lib](https://github.com/Hopding/pdf-lib), licença MIT
- [PDF.js](https://github.com/mozilla/pdf.js) da Mozilla, licença Apache 2.0
- Ícones do [Font Awesome Free](https://fontawesome.com), licença CC BY 4.0
