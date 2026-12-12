# Novidades

## 4.0.1 · 2026-12-12
- Link para o LinkedIn do autor no rodapé.

## 4.0.0 · 2026-12-09

Reformulação completa da interface e da base do aplicativo.

### Novo
- Identidade visual HAlexandre: logotipo próprio e paleta preta (claro e escuro).
- Interface nova, com tela inicial de ferramentas, área de trabalho com barra lateral, avisos discretos ("toasts") e diálogos próprios no lugar de `alert`/`confirm`.
- **Desfazer/refazer** (Ctrl+Z / Ctrl+Y), com até 30 passos.
- Seleção com **Shift+clique**, selecionar todas, limpar seleção e navegação completa pelo teclado.
- Ações rápidas em cada miniatura: visualizar, girar, editar, excluir e mover para os lados (funciona também em telas de toque).
- **Duplicar páginas** e **inverter ordem**.
- **Assinatura/selo posicionável**: arraste, redimensione e ajuste a opacidade no editor.
- **"Todas as páginas"** para repetir um texto ou uma imagem na mesma posição em todo o documento.
- Marca d'água com posição (diagonal/horizontal), cor, opacidade, tamanho e escopo (todas ou selecionadas).
- Numeração com formato, posição, tamanho, cor, **número inicial** e **página inicial** (capa sem número).
- **Imagens (JPG/PNG/WEBP) para PDF**, respeitando a orientação das fotos de celular.
- **Propriedades do documento**: título, autor, assunto e palavras-chave.
- Visualizador de página em tela cheia.
- Importação de PDFs com restrição de edição, convertendo as páginas em imagem após confirmação.
- **PWA**: instalável e funciona offline. Quando instalado, abre PDFs pelo "Abrir com…".
- Aviso ao fechar a aba com alterações não baixadas.

### Corrigido
- A marca d'água ficava deslocada do centro, porque o giro era feito a partir do canto do texto.
- Marca d'água, numeração e selo saíam no lugar errado em páginas giradas ou com MediaBox/CropBox que não começa em 0,0.
- O campo "Numerar a partir de qual página?" na verdade definia o número inicial.
- Desenhos feitos numa página depois de outra edição podiam se perder (comportamento do pdf-lib ao salvar o mesmo documento várias vezes).
- Cliques rápidos podiam disparar duas operações ao mesmo tempo.
- Vazamento de memória: os documentos antigos do PDF.js nunca eram liberados.
- Arquivos PDF sem tipo MIME (comuns em downloads e no WhatsApp) eram ignorados.
- PDFs protegidos geravam uma mensagem técnica incompreensível.
- A mensagem "salvo na sua pasta de Downloads" nem sempre era verdadeira; agora o app informa apenas que o download foi iniciado.

### Desempenho e privacidade
- As miniaturas são desenhadas sob demanda, só quando aparecem na tela, e a seleção é mantida após cada operação.
- Tailwind (CDN de desenvolvimento), Font Awesome e Google Fonts foram removidos. pdf-lib e PDF.js agora ficam no próprio repositório, e o app não faz nenhuma requisição externa.
- O PDF.js foi atualizado de 3.11 para 6.2, com suporte a JPEG 2000 e JBIG2, comuns em documentos digitalizados.

## 3.4.0
- Caixa de texto com cor, tamanho, espaçamento entre letras, fonte, negrito e itálico.
