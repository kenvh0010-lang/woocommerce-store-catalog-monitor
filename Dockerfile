FROM apify/actor-node:22

COPY . /opt/apify/actor

RUN cd /opt/apify/actor && npm install --omit=dev

CMD ["node", "src/main.js"]
