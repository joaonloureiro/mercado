# Mercado — Lista de Compras ao Vivo + Alexa Custom Skill

App leve (1 container Node 22 + SQLite) para lista de compras compartilhada em tempo real (SSE), cálculo ao vivo do valor do carrinho no supermercado, autenticação nativa via Authentik OIDC e suporte a múltiplos itens via Alexa Custom Skill PT-BR.

## Desenvolvimento local

```sh
npm install
LOCAL_DEV_USER="João" SESSION_SECRET="dev-secret-change-me-1234" DATA_DIR="./data" npm start
```

Abra `http://localhost:3000`.

## Segredos para produção no homelab

O Stack Komodo no Beelink exige estes segredos, declarados em `contracts/secrets.toml` no repositório `homelab-beelink` e armazenados somente no arquivo SOPS criptografado usado pelo Komodo:

| Nome | Como provisionar |
| --- | --- |
| `AUTH_MERCADO_CLIENT_SECRET` | Segredo gerado pelo provider OIDC confidencial do Authentik. |
| `MERCADO_SESSION_SECRET` | 32 bytes aleatórios criptograficamente seguros, codificados como 64 caracteres hexadecimais minúsculos. |

Não registre os valores no Git, em `.env` versionado ou no chat. O Stack injeta os valores no container; `ALEXA_SKILL_ID` é configuração não secreta e não substitui esses segredos.

## Configurar a Alexa Custom Skill existente

O modelo de interação está em `alexa-skill/interaction-model-pt-BR.json`. Ele oferece inclusão de vários produtos numa frase (com quantidade/unidade) e leitura dos itens pendentes. Como a Skill já foi criada no console, não crie outra.

1. No [Alexa Developer Console](https://developer.amazon.com/alexa/console/ask), abra a Skill existente e confirme que o idioma do modelo é **Portuguese (BR)**.
2. Abra **Build → Interaction Model → JSON Editor**. Substitua o conteúdo pelo arquivo `alexa-skill/interaction-model-pt-BR.json`, clique **Save Model** e depois **Build Model**. Aguarde o build terminar sem erros.
3. Copie o **Skill ID** mostrado em **Skill Information** (`amzn1.ask.skill...`) e configure-o no serviço como `ALEXA_SKILL_ID`. Não coloque esse identificador em variáveis públicas ou no código-fonte; ele deve ser um valor de configuração no runtime.
4. O endpoint só pode ser configurado quando o serviço estiver implantado e acessível por HTTPS. Em **Build → Endpoint**, selecione **HTTPS** e informe `https://mercado.joaoloureiro.dev.br/api/alexa`.
5. Selecione o tipo de certificado que corresponde ao certificado realmente servido pelo domínio: CA confiável ou wildcard assinado por CA confiável. Não use HTTP nem certificado autoassinado para publicação.
6. Em **Test**, habilite **Development** e teste:
   - “Alexa, peça para Meu Mercado adicionar arroz, farinha, feijão e mandioca.”
   - “Alexa, peça para Meu Mercado adicionar dois leites e três quilos de batata.”
   - “Alexa, pergunte para Meu Mercado o que tem na lista.”

**Segurança:** o endpoint valida a assinatura `Signature-256` e a cadeia do certificado Alexa com o ASK SDK oficial, rejeita pedidos com timestamp fora da tolerância de 150 segundos e exige correspondência exata de `ALEXA_SKILL_ID`. Não use um token na query string: a assinatura Alexa e o Skill ID são as verificações de origem. O endpoint público só deve ser configurado após o serviço estar implantado com HTTPS confiável. Depois, valide em **Test → Development** antes de habilitar/publicar a Skill.
