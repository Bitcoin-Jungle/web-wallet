const PUSH_TOKEN_SET = 'pushTokenSet'

import { useEffect, useState } from "react"

import { translate, useAuthContext, NoPropsFCT } from "store/index"

import Header from "components/header"
import TransactionList from "components/transactions/list"
import { gql } from "@apollo/client"

import {
  useDeviceNotificationTokenCreateMutation,
} from "graphql/generated"

gql`
  mutation deviceNotificationTokenCreate($deviceToken: String!) {
    deviceNotificationTokenCreate(input: { deviceToken: $deviceToken }) {
      errors {
        message
      }
      success
    }
  }
`

const firebaseConfig = {
  apiKey: "AIzaSyASYz37SmN5JGJZuMy5J8YCD6_YF70hVkQ",
  authDomain: "galoy-pura-vida.firebaseapp.com",
  projectId: "galoy-pura-vida",
  storageBucket: "galoy-pura-vida.appspot.com",
  messagingSenderId: "864118073014",
  appId: "1:864118073014:web:e2e118331b93a07f37e817",
  measurementId: "G-K06EMBK41L"
}

gql`
  query btcPriceList($range: PriceGraphRange!) {
    btcPriceList(range: $range) {
      timestamp
      price {
        base
        offset
        currencyUnit
      }
    }
  }
`

const Home: NoPropsFCT = () => {
  const { isAuthenticated } = useAuthContext()
  const [ pushToken, setPushToken ] = useState("")

  const [deviceNotificationTokenCreate] = useDeviceNotificationTokenCreateMutation()

  useEffect(() => {
    if(pushToken.length && isAuthenticated) {

      const isAlreadySet = localStorage.getItem(PUSH_TOKEN_SET)

      if(!isAlreadySet || isAlreadySet !== pushToken) {
        console.log('syncing push token to server')
        deviceNotificationTokenCreate({
          variables: {
            deviceToken: pushToken,
          }
        })

        localStorage.setItem(PUSH_TOKEN_SET, pushToken)
      }
    }
  }, [pushToken, isAuthenticated])

  useEffect(() => {
    if(
      typeof window !== "undefined" &&
      "serviceWorker" in navigator &&
      "PushManager" in window
    ) {
      let unsubscribe: (() => void) | undefined

      Promise.all([import("firebase/app"), import("firebase/messaging")]).then(
        ([{ initializeApp }, { getMessaging, getToken, onMessage }]) => {
          const app = initializeApp(firebaseConfig)
          const messaging = getMessaging(app)

          unsubscribe = onMessage(messaging, function(payload) {
            console.log(
              "[firebase-messaging-sw.js] Received foreground message ",
              payload,
            );
          })

          const getPushToken = () => {
            getToken(
              messaging,
              {
                vapidKey: "BJ8Il2h_dadKP74G6fkavY_HABuojg0mmDJdKszQYIvI2Da35NZRHX5esj3wRs5QYx0HLtjIhwB6_tjfno9GP5g",
              }
            )
            .then((currentToken) => {
              if (currentToken) {
                setPushToken(currentToken)
              } else {
                Notification.requestPermission().then((permission) => {
                  if (permission === 'granted') {
                    getPushToken()
                  }
                })
              }
            }).catch((err) => {
              console.log('An error occurred while retrieving token. ', err)
            })
          }

          getPushToken()
        },
      ).catch((err) => {
        console.log("Unable to initialize push notifications. ", err)
      })

      return () => unsubscribe?.()
    }
  }, [isAuthenticated])

  return (
    <>
      <div className="home">
        <Header page="home" />

        <div className="recent-transactions">
          {isAuthenticated && (
            <>
              <div className="header">{translate("Recent Transactions")}</div>
              <TransactionList />
            </>
          )}
        </div>
      </div>

      <div id="powered-by">
        <div className="content">
          {translate("Powered By")}{" "}
          <a href="https://galoy.io/" target="_blank" rel="noreferrer">
            Galoy
          </a>
        </div>
      </div>
    </>
  )
}

export default Home
