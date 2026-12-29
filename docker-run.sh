#!/bin/bash

docker run -d --name e2ee-im \
  -p 8008:8008 -p 5701:5701 \
  -e IM_DB_URL='jdbc:postgresql://<PG地址>:5432/matrix_im' \
  -e IM_DB_USERNAME='im_user' \
  -e IM_DB_PASSWORD='im_password' \
  -e MATRIX_SERVER_NAME='im.local' \
  -e MATRIX_PUBLIC_BASE_URL='http://<现场IP>:8008' \
  -e MATRIX_MEDIA_DIR='/app/data/media' \
  -v /opt/matrix-im/conf:/app/conf \
  -v /opt/matrix-im/media:/app/data/media \
  e2ee-im:1.0.0